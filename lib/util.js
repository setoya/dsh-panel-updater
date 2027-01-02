import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { MAX_DETAIL } from './constants.js';

export function readNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Render any thrown value as one line of text. */
export function messageOf(error) {
  if (error instanceof Error) return error.message || String(error);
  if (error === undefined || error === null) return 'unknown error';
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Keep the structured parts of a thrown/returned failure (name, code,
 * diagnostic, cause chain) so callers can still tell a timeout/cancellation
 * from a clear activation failure after it has passed through a catch block.
 */
export function describeError(value, depth = 0) {
  const empty = { name: '', code: '', diagnostic: '', message: '', cause: null, text: '' };
  if (value === undefined || value === null) return empty;
  if (typeof value === 'string') return { ...empty, message: value, text: value };
  if (typeof value !== 'object' || depth > 4) {
    const text = String(value);
    return { ...empty, message: text, text };
  }
  const field = (key) => (typeof value[key] === 'string' ? value[key] : '');
  const name = field('name');
  const code = field('code');
  const diagnostic = field('diagnostic');
  let message = field('message');
  if (!message && typeof value.text === 'string') message = value.text;
  if (!message && typeof value.reason === 'string') message = value.reason;
  if (!name && !code && !diagnostic && !message && !value.cause) return empty;
  const cause = value.cause !== undefined && value.cause !== null
    ? describeError(value.cause, depth + 1)
    : null;
  const parts = [code, diagnostic, message, cause?.text].filter(Boolean);
  return { name, code, diagnostic, message, cause, text: parts.join(' ') };
}

function token() {
  return `${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}`;
}

function syncDirectory(dir) {
  // Directory fsync is best-effort: Windows does not support fsync on a
  // directory handle, while POSIX filesystems rely on it for rename
  // durability.
  try {
    const fd = openSync(dir, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  } catch {
    /* not supported on this platform/filesystem */
  }
}

function writeTemporary(file, text, mode) {
  const fd = openSync(file, 'wx', mode);
  try {
    writeFileSync(fd, text, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function preserveCorrupt(file, reason) {
  try {
    // Never move a directory or device node out of the way: a path that is
    // not a regular file is not a corrupt copy of our state, and replacing it
    // would destroy unrelated data.
    if (!lstatSync(file).isFile()) return null;
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return null;
  }
  const target = `${file}.corrupt-${Date.now()}-${randomBytes(3).toString('hex')}`;
  try {
    renameSync(file, target);
    return target;
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    // A file may be held open without delete sharing; copy keeps the bytes
    // for forensics even when the original cannot be moved away.
    try {
      copyFileSync(file, target);
      return target;
    } catch {
      return null;
    }
  }
}

function quarantineCorrupt(file, reason) {
  const target = preserveCorrupt(file, reason);
  if (!target) throw new Error(`无法保留损坏的状态文件 ${file}，已拒绝覆盖`);
  return target;
}

function isJsonText(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Replace a small JSON/text state file atomically. The temporary file is
 * fsynced before rename so a crash cannot leave a torn primary. Keep the
 * previous readable copy as `.bak` and move an unreadable primary aside as
 * `.corrupt-*` instead of silently destroying it.
 *
 * Options:
 *   validate(text)   return false to treat the existing primary as corrupt
 *   quarantineCorrupt  preserve an unreadable primary before replacing it (default true)
 *   skipBackup       do not touch `.bak` (used by explicit backup self-heal)
 */
export function writeTextAtomic(file, text, options = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${token()}.tmp`;
  const validate = typeof options.validate === 'function' ? options.validate : isJsonText;
  const quarantine = options.quarantineCorrupt !== false;
  try {
    writeTemporary(temporary, text);
    if (existsSync(file)) {
      let previous = null;
      let valid = false;
      try {
        previous = readFileSync(file, 'utf8');
        valid = validate(previous);
      } catch {
        valid = false;
      }
      if (valid && options.skipBackup !== true) {
        const backupTemp = `${file}.bak.${token()}.tmp`;
        try {
          writeTemporary(backupTemp, previous);
          renameSync(backupTemp, `${file}.bak`);
          syncDirectory(dirname(file));
        } catch (error) {
          try { unlinkSync(backupTemp); } catch { /* temp may not exist */ }
          throw error;
        }
      } else if (!valid && quarantine) {
        quarantineCorrupt(file, 'write');
      }
    }
    renameSync(temporary, file);
    syncDirectory(dirname(file));
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* temp may not exist */ }
    throw error;
  }
}

function classifyReadError(error) {
  if (!error) return 'unreadable';
  if (error.code === 'ENOENT') return 'missing';
  if (error.code === 'EACCES' || error.code === 'EPERM') return 'permission';
  if (error.code === 'EISDIR') return 'not-file';
  return 'unreadable';
}

function readCandidate(file, validate) {
  let info = null;
  try {
    info = lstatSync(file);
  } catch (error) {
    return { ok: false, missing: error?.code === 'ENOENT', reason: classifyReadError(error), error: messageOf(error) };
  }
  if (!info.isFile()) {
    return { ok: false, missing: false, reason: 'not-file', error: `${file} 不是普通文件` };
  }
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { ok: false, missing: false, reason: classifyReadError(error), error: messageOf(error) };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, missing: false, reason: 'corrupt', error: messageOf(error), text };
  }
  if (typeof validate === 'function') {
    let verdict;
    try {
      verdict = validate(value, text);
    } catch (error) {
      verdict = { ok: false, error: messageOf(error) };
    }
    if (verdict === false || (verdict && verdict.ok === false)) {
      const detail = verdict && typeof verdict === 'object' && verdict.error ? verdict.error : '数据结构无效';
      return { ok: false, missing: false, reason: 'invalid', error: detail, text, value };
    }
  }
  return { ok: true, value, text };
}

/**
 * Read JSON from the primary, then from the last readable backup. Returns a
 * structured result so callers can validate their own schema, tell a first
 * install (missing) from corruption/permission errors, and surface a fallback
 * signal instead of silently reviving stale backup data.
 *
 * With repair:true a corrupt/invalid primary is quarantined and rewritten
 * from the verified backup (the backup itself is preserved).
 */
export function readJsonDetailed(file, options = {}) {
  const validate = options.validate;
  const backupFile = `${file}.bak`;
  const primary = readCandidate(file, validate);
  if (primary.ok) {
    return {
      ok: true,
      value: primary.value,
      text: primary.text,
      source: 'primary',
      recovered: false,
      repaired: false,
      reason: 'ok',
    };
  }
  const backup = readCandidate(backupFile, validate);
  const base = {
    primaryError: primary.error,
    reason: primary.reason,
    backupError: backup.ok ? undefined : backup.error,
    missing: primary.missing && backup.missing,
  };
  if (backup.ok) {
    let repaired = false;
    let corruptPath = null;
    let repairError = null;
    if (options.repair === true && (primary.missing || ['corrupt', 'invalid'].includes(primary.reason))) {
      try {
        if (!primary.missing) corruptPath = quarantineCorrupt(file, 'read-repair');
        writeTextAtomic(file, backup.text, { skipBackup: true });
        repaired = true;
      } catch (error) {
        repairError = messageOf(error);
      }
    }
    return {
      ok: true,
      value: backup.value,
      text: backup.text,
      source: 'backup',
      recovered: true,
      repaired,
      corruptPath,
      repairError,
      ...base,
    };
  }
  return { ok: false, value: null, source: 'none', recovered: false, repaired: false, ...base };
}

/** Backward-compatible value accessor. Use readJsonDetailed for schema signals. */
export function readJsonWithBackup(file, options = {}) {
  const result = readJsonDetailed(file, options);
  return result.ok ? result.value : null;
}

/** A Host package operation is only successful when it actually applied. */
export function changeFailed(change) {
  if (!change || typeof change !== 'object') return true;
  if (change.error) return true;
  return change.application !== 'applied' && change.application !== 'restart-required';
}

export function changeFailureText(change, fallback = 'update failed') {
  const error = change?.error;
  const detail = error?.diagnostic || error?.message || error?.code;
  if (detail) return detail;
  if (change?.application === 'cancelled') return '更新被宿主取消，未完成应用';
  if (change && typeof change === 'object' && !change.application) return `${fallback}（宿主未返回应用状态）`;
  return fallback;
}

/** Keep the tail of a long diagnostic; package-manager failures put the cause last. */
export function tail(text) {
  const value = String(text ?? '');
  return value.length <= MAX_DETAIL ? value : `…${value.slice(value.length - MAX_DETAIL)}`;
}
