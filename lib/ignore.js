import { SELF_NAME } from './constants.js';
import { compareVersions } from './semver.js';
import { ignoreKey, normalizeIgnored, UNVERIFIED_NOTES, readSettings, writeSettings } from './settings.js';
import { report } from './report.js';
import { moveRowBucket } from './restore.js';

/**
 * Drop ignored-version holds at or below what is now installed: those
 * versions can never be offered again, so keeping their settings entries
 * would grow without bound. Unknown (unparseable) keys and holds on newer
 * versions survive.
 */
export function pruneIgnoredVersions(name, installedVersion) {
  const preference = readSettings();
  const keys = preference.ignoredVersions ?? [];
  const keep = keys.filter((entry) => {
    const text = String(entry);
    const at = text.lastIndexOf('@');
    if (at <= 0) return true;
    if (text.slice(0, at) !== name) return true;
    const order = compareVersions(text.slice(at + 1), installedVersion);
    return order === null || order === 1;
  });
  if (keep.length === keys.length) return;
  report.settings = writeSettings({ ignoredVersions: keep });
}

const IGNORE_LIMIT = 200;

function storedIgnoreKey(value) {
  return String(value).trim().slice(0, 300);
}

function ignoreLimitError(dropped = 1) {
  return {
    ok: false,
    error: `忽略列表已达上限（${IGNORE_LIMIT} 条），${dropped} 条新的忽略规则未保存；请先恢复部分已忽略条目后重试`,
    limit: IGNORE_LIMIT,
  };
}

/** Mark rows whose installed version already carries a user-ignored check state. */
export function markIgnoredChecks(rows, settings) {
  const ignored = new Set(settings?.ignoredChecks ?? []);
  for (const row of rows) {
    const key = `${row.name}@${String(row.from ?? '').trim()}`;
    row.checkIgnored = ignored.has(key);
  }
}

export const acknowledge = (body) => {
  const action = String(body?.action ?? '');
  const key = String(body?.key ?? '');
  const ignored = new Set(readSettings().ignored ?? []);
  const keyOf = (row) => row.key ?? ignoreKey(row.stage, row.target);
  /** Flip the flag on the rows already in the report instead of deleting them. */
  const flag = (predicate, value) => {
    for (const row of report.errors) {
      if (predicate(row)) row.ignored = value;
    }
  };
  const additions = [];
  let predicate = null;
  let flagValue = null;
  if (action === 'ignore') {
    if (!key) return { ok: false, error: '缺少要忽略的条目' };
    if (!ignored.has(key)) {
      ignored.add(key);
      additions.push(key);
    }
    predicate = (row) => keyOf(row) === key;
    flagValue = true;
  } else if (action === 'unignore') {
    if (!key) return { ok: false, error: '缺少要恢复的条目' };
    ignored.delete(key);
    predicate = (row) => keyOf(row) === key;
    flagValue = false;
  } else if (action === 'clear') {
    ignored.clear();
    // Restoring is what the user sees: every suppressed row comes back at once.
    predicate = () => true;
    flagValue = false;
  } else if (action === 'ignore-all') {
    for (const row of report.errors) {
      const rowKey = keyOf(row);
      if (!ignored.has(rowKey)) {
        ignored.add(rowKey);
        additions.push(rowKey);
      }
    }
    predicate = () => true;
    flagValue = true;
  } else {
    return { ok: false, error: '未知操作' };
  }
  const next = [...ignored];
  if (additions.length > 0) {
    const accepted = new Set(normalizeIgnored(next));
    const dropped = additions.filter((entry) => !accepted.has(storedIgnoreKey(entry)));
    if (dropped.length > 0) return ignoreLimitError(dropped.length);
  }
  const saved = writeSettings({ ignored: next });
  const savedSet = new Set(saved.ignored ?? []);
  const unsaved = additions.filter((entry) => !savedSet.has(storedIgnoreKey(entry)));
  if (unsaved.length > 0) return ignoreLimitError(unsaved.length);
  report.settings = saved;
  flag(predicate, flagValue);
  const active = report.errors.filter((row) => !row.ignored);
  report.counts.failed = active.filter((row) => row.severity === 'error').length;
  report.counts.warned = active.filter((row) => row.severity === 'warning').length;
  report.lastRunFailed = report.counts.failed > 0;
  return { ok: true, ignored: saved.ignored ?? [] };
};

export const setVersionIgnored = (name, version, ignore) => {
  const row = (report.plugins ?? []).find((item) => item.name === name);
  if (name === SELF_NAME && !row?.selfUpdateable) {
    return { ok: false, error: '本地或自定义安装的更新器不会被自动覆盖' };
  }
  const wanted = String(version ?? row?.ignoredVersion ?? row?.to ?? '').trim().slice(0, 80);
  if (!row || !wanted) return { ok: false, error: '没有找到这个待处理版本，请重新检查' };
  const key = `${name}@${wanted}`;
  const preference = readSettings();
  const current = preference.ignoredVersions ?? [];
  let saved;
  if (ignore) {
    if (row.to !== wanted || compareVersions(wanted, row.from) !== 1) {
      return { ok: false, error: '只能忽略尚未安装的新版本' };
    }
    // A newer hold supersedes older holds: only the latest ignored version
    // per plugin can ever be offered again.
    const previous = current.filter((entry) => {
      const text = String(entry);
      const at = text.lastIndexOf('@');
      if (at <= 0 || text.slice(0, at) !== name) return true;
      return compareVersions(text.slice(at + 1), wanted) !== -1;
    });
    const next = [...new Set([...previous, key])];
    if (!normalizeIgnored(next).includes(storedIgnoreKey(key))) return ignoreLimitError();
    saved = writeSettings({ ignoredVersions: next });
    if (!(saved.ignoredVersions ?? []).includes(storedIgnoreKey(key))) return ignoreLimitError();
    const wasStatus = row.status;
    moveRowBucket(wasStatus, 'skipped');
    row.status = 'skipped';
    row.note = 'version-ignored';
    row.ignoredVersion = wanted;
  } else {
    saved = writeSettings({ ignoredVersions: current.filter((entry) => entry !== key) });
    if (row.note === 'version-ignored') {
      // Releasing a held version makes it actionable again, not "latest".
      // Keep it in the skipped bucket until the next cycle: with automatic
      // updates enabled the Host will install it then; with them disabled
      // (or this being a deferred cycle) the client shows it as available.
      row.status = 'skipped';
      row.note = preference.autoUpdate === false ? 'auto-update-off' : 'deferred';
      delete row.ignoredVersion;
    }
  }
  report.settings = saved;
  return { ok: true, status: ignore ? 'ignored' : 'restored', version: wanted };
};

export const setUnverifiedIgnored = (name, version, ignore) => {
  const row = (report.plugins ?? []).find((item) => item.name === name);
  const installed = String(row?.from ?? '').trim().slice(0, 80);
  const wanted = String(version ?? (ignore ? installed : '')).trim().slice(0, 80);
  if (!row || !installed) return { ok: false, error: '没有找到这个插件的当前版本，请重新检查' };
  if (!wanted || (ignore && wanted !== installed)) {
    return { ok: false, error: '只能忽略当前安装版本的未核对状态' };
  }
  const key = `${name}@${wanted}`;
  const preference = readSettings();
  const current = preference.ignoredChecks ?? [];
  if (ignore) {
    const hasNewer = Boolean(row.to) && row.to !== row.from;
    const canSilence =
      !hasNewer &&
      row.status !== 'failed' &&
      !(Number(row.runtime && row.runtime.failed) > 0) &&
      UNVERIFIED_NOTES.has(String(row.note ?? ''));
    if (!canSilence) return { ok: false, error: '只能忽略无法核对更新的插件状态' };
  }
  const ignoredChecks = ignore
    ? [...new Set([...current, key])]
    : current.filter((entry) => entry !== key);
  if (ignore && !normalizeIgnored(ignoredChecks).includes(storedIgnoreKey(key))) return ignoreLimitError();
  const saved = writeSettings({ ignoredChecks });
  if (ignore && !(saved.ignoredChecks ?? []).includes(storedIgnoreKey(key))) return ignoreLimitError();
  report.settings = saved;
  row.checkIgnored = ignore;
  return { ok: true, status: ignore ? 'ignored' : 'restored', version: wanted };
};
