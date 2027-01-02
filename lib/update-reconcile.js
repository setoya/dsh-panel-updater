import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { installedPackagePath, installedVersionOnDisk } from './checkpoints.js';
import { profileRoot } from './paths.js';
import { compareVersions } from './semver.js';
import { describeError } from './util.js';

const COMMON_ENTRIES = [
  'index.js',
  'index.mjs',
  'index.cjs',
  'index.jsx',
  'lib/index.js',
  'lib/index.mjs',
  'lib/index.cjs',
];
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

function cleanVersion(value) {
  return String(value ?? '').trim().replace(/^v(?=\d)/i, '');
}

async function regularFile(root, target) {
  if (typeof target !== 'string' || !target.trim() || target.includes('\0')) return false;
  const absolute = resolve(root, target);
  const rel = relative(root, absolute);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)) return false;
  try {
    return (await stat(absolute)).isFile();
  } catch {
    return false;
  }
}

function exportedEntry(exportsField) {
  if (typeof exportsField === 'string') return exportsField;
  if (!exportsField || typeof exportsField !== 'object' || Array.isArray(exportsField)) return null;
  const root = Object.prototype.hasOwnProperty.call(exportsField, '.') ? exportsField['.'] : exportsField;
  const pick = (value) => {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = pick(item);
        if (found) return found;
      }
      return null;
    }
    if (!value || typeof value !== 'object') return null;
    for (const key of ['import', 'default', 'node', 'require', 'module', 'browser']) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        const found = pick(value[key]);
        if (found) return found;
      }
    }
    return null;
  };
  return pick(root);
}

/**
 * Decide whether an on-disk package is a complete install rather than a
 * half-written or corrupted directory. Only used before preserving an
 * unconfirmed/racing update as externally completed; updates acknowledged by
 * the Host keep their existing verification path.
 */
export async function installedPackageComplete(profileDir, name, version) {
  try {
    const root = installedPackagePath(profileDir, name);
    const info = await stat(root);
    if (!info.isDirectory()) return { ok: false, reason: '安装路径不是目录' };
    const raw = await readFile(join(root, 'package.json'));
    if (raw.length > MAX_MANIFEST_BYTES) return { ok: false, reason: 'package.json 过大' };
    const manifest = JSON.parse(raw.toString('utf8'));
    if (!manifest || typeof manifest !== 'object' || typeof manifest.name !== 'string' || !manifest.name.trim()) {
      return { ok: false, reason: 'package.json 缺少包名' };
    }
    if (manifest.version !== version) return { ok: false, reason: 'package.json 版本与磁盘版本不一致' };
    const declaredMain = typeof manifest.main === 'string' && manifest.main.trim() ? manifest.main : null;
    if (declaredMain && !(await regularFile(root, declaredMain))) {
      return { ok: false, reason: `声明的入口 ${manifest.main} 不存在` };
    }
    const patch = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh.bundle?.patch : null;
    if (typeof patch === 'string' && patch.trim() && !(await regularFile(root, patch))) {
      return { ok: false, reason: `声明的 bundle patch ${patch} 不存在` };
    }
    const exported = exportedEntry(manifest.exports);
    if (exported && !(await regularFile(root, exported))) {
      return { ok: false, reason: `声明的入口 ${exported} 不存在` };
    }
    // A manifest-only directory is not a usable plugin, even when it has no
    // explicit main/exports field. Require at least one conventional entry.
    if (!declaredMain && !exported) {
      let found = false;
      for (const candidate of COMMON_ENTRIES) {
        if (await regularFile(root, candidate)) { found = true; break; }
      }
      if (!found) return { ok: false, reason: '未找到可用的插件入口文件' };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error?.message || String(error) };
  }
}

export function isNotNewerFailure(value) {
  const text = typeof value === 'string' ? value : describeError(value).text;
  return /not[ -]a[ -]version[ -]newer/i.test(String(text ?? ''));
}

const AMBIGUOUS_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'ECONNABORTED',
  'ERR_TIMEOUT',
  'ERR_CANCELED',
  'ERR_CANCELLED',
  'CANCELED',
  'CANCELLED',
  'ABORT_ERR',
  'ERR_ABORT',
  'UND_ERR_ABORTED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);
const AMBIGUOUS_TEXT = /timed?\s*out|timeout|cancel(?:led|ed)?|abort(?:ed)?|unknown|no\s+response|无响应|超时|取消|未返回/i;
const AMBIGUOUS_NAMES = /^(Timeout|Abort|Canceled|Cancelled)Error$/i;

/**
 * Errors that cannot prove our own manager changed the installation: a
 * timeout, cancellation, or lost/unrecognized response may belong to a
 * concurrent update that finished normally. A clear activation failure is
 * different — when the Host returned `failed` with a real diagnostic, a
 * complete target on disk is our half-applied update and must still roll back.
 * Accepts message text or a structured error/result object; codes such as
 * ETIMEDOUT survive even when the message carries no "timeout" wording.
 */
export function isAmbiguousUpdateFailure(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return AMBIGUOUS_TEXT.test(value);
  if (typeof value !== 'object') return AMBIGUOUS_TEXT.test(String(value));
  const facts = describeError(value);
  if (facts.code && AMBIGUOUS_CODES.has(String(facts.code).toUpperCase())) return true;
  if (facts.name && AMBIGUOUS_NAMES.test(facts.name)) return true;
  if (AMBIGUOUS_TEXT.test(facts.text)) return true;
  if (facts.cause) return isAmbiguousUpdateFailure(facts.cause);
  return false;
}

/**
 * Classify an update failure against what is actually on disk.
 *
 * - external: the Host explicitly reported "not a version newer" and the
 *   complete target is already installed; the row is already current.
 * - preserve: the disk holds a complete target/above version, but the Host's
 *   failure/cancel/timeout/unknown verdict is still the operation's real
 *   result. Keep the checkpoint and do not overwrite it automatically.
 * - incomplete: a target/above package directory exists but is not a usable
 *   install (missing entry file etc.). Report it as incomplete and leave the
 *   user's files untouched instead of claiming current or rolling back.
 * - recover: no complete goal state is present; rollback may proceed.
 */
export async function reconcileFailedPackage(name, wanted, failure = '', options = {}) {
  const onDisk = await installedVersionOnDisk(profileRoot(), name).catch(() => null);
  if (!onDisk) return { action: 'recover', version: null };
  const target = cleanVersion(wanted);
  if (!target) return { action: 'recover', version: onDisk };
  const order = compareVersions(onDisk, target);
  if (order === null || order < 0) return { action: 'recover', version: onDisk };
  const complete = await installedPackageComplete(profileRoot(), name, onDisk);
  if (!complete.ok) return { action: 'incomplete', version: onDisk, incomplete: complete.reason };
  if (order === 1) return { action: 'external', version: onDisk, order };
  if (order === 0 && isNotNewerFailure(failure)) return { action: 'external', version: onDisk };
  if (order === 0 && !options?.ambiguous) return { action: 'recover', version: onDisk, order };
  return { action: 'preserve', version: onDisk, order };
}

export const reconcileText = {
  preserved(version) {
    return `磁盘上已有完整的 ${version}，已保留且未自动回滚；本次宿主结果仍按未确认记录，请重新检查确认`;
  },
};

export function installIncompleteText(name, version, reason = '') {
  const why = reason ? `（${reason}）` : '';
  return `磁盘上的 ${name}@${version} 安装不完整${why}，不能视为已安装或已是最新；已保留现场且未自动回滚，请重新安装修复`;
}
