import { resolve } from 'node:path';
import { LOOKUP_TIMEOUT_MS } from './constants.js';
import { messageOf } from './util.js';
import { parseVersion, compareVersions } from './semver.js';

/**
 * One registry lookup with a hard timeout and a single retry.
 * A source that stalls must not hold the whole cycle, and one transient network
 * hiccup should not raise a red problem the user cannot act on.
 * @param manager - the plugin manager service.
 * @param name - installed profile dependency name.
 */
export async function listVersionsBounded(manager, name) {
  let failure = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const list = await manager.listVersions(
        name,
        undefined,
        AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      );
      if (list?.status === 'refused' && list.problem === 'network' && attempt === 0) {
        failure = list;
      } else {
        return list;
      }
    } catch (error) {
      failure = error;
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 700));
  }
  if (failure instanceof Error) throw failure;
  return failure;
}

/**
 * Automatic-update eligibility shared by the market index and the registry.
 *
 * Policy: only stable releases are eligible for automatic updates. A release
 * with a SemVer prerelease suffix (`2.0.0-beta.1`) or an explicit
 * `prerelease: true` flag is never chosen — not even when it is the only
 * published version. Being conservative here keeps both sources in agreement
 * and makes an automatic check predictable; installing or rolling back to a
 * specific prerelease remains possible through the explicit-version paths,
 * which keep the full published list (see `rollbackCandidates`).
 */
export function isStableRelease(item) {
  const version = typeof item?.version === 'string' ? item.version.trim() : '';
  const parsed = parseVersion(version);
  return Boolean(parsed) && parsed.pre.length === 0 && item?.prerelease !== true;
}

/**
 * Choose the version to install from one `listVersions` answer.
 *
 * The result always distinguishes three outcomes so callers never treat an
 * unverified lookup as "already current":
 * - `ok: true, status: 'selected'` — a stable compatible release was chosen;
 * - `ok: true, status: 'empty' | 'no-candidate'` — the registry did answer,
 *   but there is no automatically installable stable release (`problem` says
 *   whether the list was incompatible or only offered prereleases);
 * - `ok: false, status: 'failed'` — no usable answer was obtained
 *   (`problem` / `reason` describe the lookup failure).
 */
export function pickRegistryVersion(list) {
  const failed = (problem, reason = null) => ({
    ok: false,
    status: 'failed',
    version: null,
    problem,
    reason,
  });
  if (!list || typeof list !== 'object' || list.status !== 'listed') {
    return failed(list?.problem ?? 'lookup-failed', list?.reason ?? null);
  }
  if (!Array.isArray(list.versions)) {
    return failed('invalid-response', 'listVersions() returned a listed answer without a versions array');
  }
  // An empty list is the normal "already newest" answer, not a problem.
  if (list.versions.length === 0) {
    return { ok: true, status: 'empty', version: null, problem: null, reason: null };
  }
  // The registry answers in publication order, not version order: sort
  // explicitly so [1.9.0, 1.10.0] picks 1.10.0. Unparseable entries never win.
  const usable = list.versions
    .filter((item) => item && typeof item.version === 'string' && item.bundle !== false && !item.incompatible)
    .filter((item) => parseVersion(item.version.trim()) !== null)
    .sort((a, b) => (compareVersions(b.version.trim(), a.version.trim()) ?? 0) || b.version.localeCompare(a.version));
  if (usable.length === 0) {
    return {
      ok: true,
      status: 'no-candidate',
      version: null,
      problem: 'no-compatible-version',
      reason: null,
    };
  }
  const stable = usable.filter(isStableRelease);
  if (stable.length === 0) {
    return {
      ok: true,
      status: 'no-candidate',
      version: null,
      problem: 'no-compatible-version',
      reason: 'no-stable-release',
    };
  }
  return { ok: true, status: 'selected', version: stable[0].version, problem: null, reason: null };
}

/**
 * All published versions strictly older than the installed one, newest first.
 * Keep incompatible releases in the list so the picker can explain why they
 * cannot be installed; the rollback handler validates again before installing.
 */
export function rollbackCandidates(list, current) {
  if (!list || list.status !== 'listed') {
    return { ok: false, error: list?.reason || list?.problem || 'registry did not return a version list' };
  }
  const seen = new Set();
  const versions = [];
  for (const item of Array.isArray(list.versions) ? list.versions : []) {
    const version = typeof item?.version === 'string' ? item.version.trim() : '';
    if (!version || seen.has(version)) continue;
    seen.add(version);
    const order = compareVersions(version, current);
    if (order === null || order >= 0) continue;
    const parsed = parseVersion(version);
    versions.push({
      version,
      prerelease: item.prerelease === true || Boolean(parsed && parsed.pre.length > 0),
      compatible: item.bundle !== false && !item.incompatible,
      reason: item.bundle === false ? 'not-bundle' : item.incompatible ? 'incompatible-host' : null,
    });
  }
  versions.sort((a, b) => (compareVersions(b.version, a.version) ?? 0) || a.version.localeCompare(b.version));
  return { ok: true, versions, total: versions.length };
}

/**
 * Read every published release from the npm registry, not the plugin manager's
 * `listVersions`: that API deliberately returns only newer releases (capped at
 * 20), so it can neither populate a rollback picker nor validate an older target.
 * The full manifest is needed because npm's abbreviated install metadata omits
 * the custom `dsh.bundle` declaration. Engine/peer compatibility is enforced by
 * the plugin manager at install time; here we only rule out packages that do
 * not declare a DSH bundle at all.
 */
export async function publishedRollbackCandidates(name, current) {
  const target = String(name ?? '');
  if (!target) return { ok: false, error: '包名为空' };
  const path = target.startsWith('@')
    ? `@${encodeURIComponent(target.slice(1))}`
    : encodeURIComponent(target);
  let response;
  try {
    response = await fetch(`https://registry.npmjs.org/${path}`, {
      headers: { accept: 'application/json', 'user-agent': 'dsh-panel-updater' },
      signal: AbortSignal.timeout(20_000),
      redirect: 'follow',
    });
  } catch (error) {
    return { ok: false, error: `无法连接 npm：${messageOf(error)}` };
  }
  if (!response.ok) return { ok: false, error: `npm 返回 HTTP ${response.status}` };
  let document;
  try {
    document = await response.json();
  } catch (error) {
    return { ok: false, error: `npm 返回了无法解析的数据：${messageOf(error)}` };
  }
  const records = document && typeof document === 'object' ? document.versions : null;
  if (!records || typeof records !== 'object' || Array.isArray(records)) {
    return { ok: false, error: 'npm 没有返回这个包的版本列表' };
  }
  const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const items = [];
  for (const [version, manifest] of Object.entries(records)) {
    if (!isRecord(manifest)) continue;
    const dsh = isRecord(manifest.dsh) ? manifest.dsh : null;
    items.push({ version, bundle: Boolean(dsh && isRecord(dsh.bundle)) });
  }
  return rollbackCandidates({ status: 'listed', versions: items }, current);
}

/** Cache of "name@version" to the DSH range that release declares. */
export const hostRequirementCache = new Map();

/**
 * Read what DSH range one published release declares.
 *
 * A plugin can be skipped because its release targets a newer host; telling the
 * user only "needs a newer DSH" hides the one fact they need — which version.
 * The declaration lives in the published manifest, so it is read once per
 * name@version and cached; any failure just means the generic wording is used.
 *
 * @returns the declared range, or null when the manifest does not say.
 */
export async function requiredHostRange(name, version) {
  const target = String(name ?? '');
  const release = String(version ?? '');
  if (!target || !release) return null;
  const key = `${target}@${release}`;
  if (hostRequirementCache.has(key)) return hostRequirementCache.get(key);
  let range = null;
  try {
    const registryName = target.startsWith('@') ? target.replace('/', '%2F') : target;
    const response = await fetch(
      `https://registry.npmjs.org/${registryName}/${encodeURIComponent(release)}`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (response.ok) {
      const meta = await response.json();
      const declared =
        meta?.engines?.dsh ??
        meta?.dsh?.engines?.dsh ??
        meta?.dsh?.compatibility?.dsh ??
        (meta?.peerDependencies ?? {})['@deepseek-ai/dsh'] ??
        null;
      if (typeof declared === 'string' && declared.trim()) range = declared.trim();
    }
  } catch {
    range = null;
  }
  if (hostRequirementCache.size >= 300) {
    const oldest = hostRequirementCache.keys().next().value;
    if (oldest !== undefined) hostRequirementCache.delete(oldest);
  }
  hostRequirementCache.set(key, range);
  return range;
}
