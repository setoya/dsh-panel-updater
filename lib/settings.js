import { lstatSync, readFileSync } from 'node:fs';
import { messageOf, readJsonDetailed, writeTextAtomic } from './util.js';
import { settingsFile } from './paths.js';

export const SETTINGS_SCHEMA = 2;

export const DEFAULT_SETTINGS = {
  autoCheck: true,
  autoUpdate: true,
  checkOnStartup: true,
  intervalMinutes: 120,
  /** `stage:target` keys the user chose to stop seeing. */
  ignored: [],
  /** Versions the user explicitly kept back, as `package@version`. */
  ignoredVersions: [],
  /** Unverifiable plugin states the user chose to silence, as `package@installed`. */
  ignoredChecks: [],
};

/** One ignore key: the stage plus the object it was reported against. */
export function ignoreKey(stage, target) {
  return `${String(stage ?? '')}:${String(target ?? '')}`;
}

/** Row notes that mean "there was no source version to compare", not "there is no update". */
export const UNVERIFIED_NOTES = new Set(['not-updatable', 'not-found', 'no-compatible-version', 'github-rate-limited', 'api-unavailable']);

/** Keep the ignore list bounded and string-only; a bad file must not break settings. */
export function normalizeIgnored(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of value) {
    const key = typeof entry === 'string' ? entry.trim().slice(0, 300) : '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= 200) break;
  }
  return out;
}

export function clampInterval(value) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_SETTINGS.intervalMinutes;
  return Math.min(24 * 60, Math.max(5, Math.round(minutes)));
}

/** Normalize whatever is on disk into the exact shape the panel renders. */
export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    autoCheck: source.autoCheck !== false,
    autoUpdate: source.autoUpdate !== false,
    checkOnStartup: source.checkOnStartup !== false,
    intervalMinutes: clampInterval(source.intervalMinutes ?? DEFAULT_SETTINGS.intervalMinutes),
    ignored: normalizeIgnored(source.ignored),
    ignoredVersions: normalizeIgnored(source.ignoredVersions),
    ignoredChecks: normalizeIgnored(source.ignoredChecks),
  };
}

/**
 * Validate the stored shape before trusting it. A parseable object with
 * mistyped booleans (for example `"autoUpdate": "false"`) used to normalize to
 * `true`; that is corruption, not a user preference.
 */
export function validateSettingsValue(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '设置文件不是 JSON 对象' };
  }
  if (raw.schemaVersion !== undefined) {
    if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) {
      return { ok: false, error: '设置文件版本号无效' };
    }
    if (raw.schemaVersion > SETTINGS_SCHEMA) {
      return { ok: false, error: `设置文件来自更新的版本（schema ${raw.schemaVersion}）` };
    }
  }
  for (const key of ['autoCheck', 'autoUpdate', 'checkOnStartup']) {
    if (key in raw && typeof raw[key] !== 'boolean') {
      return { ok: false, error: `设置项 ${key} 不是布尔值` };
    }
  }
  if ('intervalMinutes' in raw && (typeof raw.intervalMinutes !== 'number' || !Number.isFinite(raw.intervalMinutes))) {
    return { ok: false, error: '设置项 intervalMinutes 不是有效数字' };
  }
  for (const key of ['ignored', 'ignoredVersions', 'ignoredChecks']) {
    if (key in raw && (!Array.isArray(raw[key]) || raw[key].some((entry) => typeof entry !== 'string'))) {
      return { ok: false, error: `设置项 ${key} 不是字符串数组` };
    }
  }
  return { ok: true };
}

function validateSettingsText(text) {
  try {
    return validateSettingsValue(JSON.parse(text)).ok;
  } catch {
    return false;
  }
}

function conservative(settings) {
  return {
    ...settings,
    autoCheck: false,
    autoUpdate: false,
    checkOnStartup: false,
  };
}

function readBackup(file) {
  try {
    const info = lstatSync(`${file}.bak`);
    if (!info.isFile()) return { ok: false, error: '.bak 不是普通文件' };
    const text = readFileSync(`${file}.bak`, 'utf8');
    let value;
    try {
      value = JSON.parse(text);
    } catch (error) {
      return { ok: false, error: messageOf(error), reason: 'corrupt' };
    }
    const verdict = validateSettingsValue(value);
    if (!verdict.ok) return { ok: false, error: verdict.error, reason: 'invalid', value };
    return { ok: true, value, text, legacy: value.schemaVersion === undefined };
  } catch (error) {
    return { ok: false, error: messageOf(error), reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
}

function stateFromSettings(settings, extra) {
  return { settings, ...extra };
}

/**
 * Read settings with the full provenance needed to distinguish first install,
 * corruption, permission failures, unsupported formats and legacy migration.
 */
export function readSettingsDetailed() {
  const file = settingsFile();
  const primary = readJsonDetailed(file, { validate: validateSettingsValue, repair: false });
  if (primary.ok && primary.source === 'primary') {
    const legacy = primary.value.schemaVersion === undefined;
    let warning = null;
    if (legacy) warning = '检测到旧版设置文件，已在内存中迁移；下次保存时写入新格式';
    const settings = normalizeSettings(primary.value);
    if (warning) Object.defineProperty(settings, 'migrationWarning', { value: warning, enumerable: false });
    return stateFromSettings(settings, {
      file,
      source: 'primary',
      primaryExists: true,
      conservative: false,
      recovered: false,
      repaired: false,
      migrated: legacy,
      reason: 'ok',
      warning,
      error: null,
    });
  }

  const backup = readBackup(file);
  const primaryMissing = primary.reason === 'missing';
  const repairable = primaryMissing || ['corrupt', 'invalid'].includes(primary.reason);
  const safePrimary = ['missing', 'corrupt', 'invalid'].includes(primary.reason);

  if (backup.ok) {
    // A valid backup is preferred. A corrupt primary is quarantined, never
    // silently destroyed, and the fallback is always reported.
    let repaired = false;
    let corruptPath = null;
    let repairError = null;
    if (repairable) {
      // readJsonDetailed({repair:true}) recreates a missing primary and
      // quarantines a corrupt one, returning the exact preserving path.
      const repair = readJsonDetailed(file, { validate: validateSettingsValue, repair: true });
      repaired = repair.repaired === true;
      corruptPath = repair.corruptPath ?? null;
      repairError = repair.repairError ?? null;
    }
    const base = normalizeSettings(backup.value);
    if (!safePrimary) {
      const settings = conservative(base);
      const warning = `设置主文件读取异常（${primary.reason}：${primary.error}），已进入保守模式并关闭自动检查/自动更新`;
      settings.warning = warning;
      settings.conservative = true;
      return stateFromSettings(settings, {
        file,
        source: primary.reason,
        primaryExists: true,
        conservative: true,
        recovered: true,
        repaired: false,
        migrated: backup.legacy === true,
        reason: primary.reason,
        warning,
        error: `${primary.reason}: ${primary.error}`,
        backupUsed: true,
        backupError: backup.error ?? null,
      });
    }
    const settings = base;
    const warning = repaired
      ? '设置主文件损坏或缺失，已从备份恢复并保留损坏副本'
      : `设置主文件损坏或缺失，正在使用备份数据${repairError ? `（写回失败：${repairError}）` : ''}`;
    settings.warning = warning;
    settings.recoveredFromBackup = true;
    return stateFromSettings(settings, {
      file,
      source: 'backup',
      primaryExists: true,
      conservative: false,
      recovered: true,
      repaired,
      migrated: backup.legacy === true,
      reason: primary.reason,
      warning,
      error: primary.error ?? null,
      backupError: null,
      corruptPath,
      repairError,
    });
  }

  if (primaryMissing && backup.reason === 'missing') {
    return stateFromSettings(normalizeSettings(DEFAULT_SETTINGS), {
      file,
      source: 'missing',
      primaryExists: false,
      conservative: false,
      recovered: false,
      repaired: false,
      migrated: false,
      reason: 'first-install',
      warning: null,
      error: null,
    });
  }

  if (!safePrimary) {
    const settings = conservative(backup.ok ? normalizeSettings(backup.value) : normalizeSettings(DEFAULT_SETTINGS));
    const warning = `设置主文件无法读取（${primary.reason}：${primary.error}），已进入保守模式并关闭自动检查/自动更新`;
    settings.warning = warning;
    settings.conservative = true;
    return stateFromSettings(settings, {
      file,
      source: primary.reason,
      primaryExists: true,
      conservative: true,
      recovered: backup.ok,
      repaired: false,
      migrated: false,
      reason: primary.reason,
      warning,
      error: `${primary.reason}: ${primary.error}`,
      backupError: backup.ok ? null : backup.error,
    });
  }

  if (!backup.ok && backup.reason !== 'missing') {
    // Primary is bad and the backup is also unusable: conservative mode.
  }
  const settings = conservative(normalizeSettings(DEFAULT_SETTINGS));
  const warning = `设置文件损坏或无法解析，且没有可用的备份，已进入保守模式并关闭自动检查/自动更新；原配置未覆盖。请检查 ${file}`;
  settings.warning = warning;
  settings.conservative = true;
  return stateFromSettings(settings, {
    file,
    source: primary.reason,
    primaryExists: true,
    conservative: true,
    recovered: false,
    repaired: false,
    migrated: false,
    reason: primary.reason,
    warning,
    error: primary.error ? `${primary.reason}: ${primary.error}` : '设置文件损坏且无可用备份',
    backupError: backup.error,
  });
}

/** Read the saved settings; defaults apply only when the file is genuinely absent. */
export function readSettings() {
  return readSettingsDetailed().settings;
}

/** Machine-readable provenance for UI warnings and repair flows. */
export function getSettingsStatus() {
  const state = readSettingsDetailed();
  return {
    file: state.file,
    source: state.source,
    conservative: state.conservative,
    recovered: state.recovered,
    repaired: state.repaired,
    migrated: state.migrated,
    reason: state.reason,
    warning: state.warning ?? null,
    error: state.error ?? null,
    backupError: state.backupError ?? null,
  };
}

/**
 * Merge a patch into the saved settings and return the result. When the
 * primary is unreadable and no valid backup exists, writing would destroy the
 * only copy of the user's configuration, so it is refused unless the caller
 * explicitly confirms (force/allowRepairCorrupt).
 */
export function writeSettings(patch, options = {}) {
  // Validate the patch before any coercion: normalizeSettings defaults
  // missing booleans to true, so a string "false" must never reach it.
  const candidate = patch === undefined || patch === null ? {} : patch;
  const verdict = validateSettingsValue(candidate);
  if (!verdict.ok) {
    throw new Error(`设置保存失败：${verdict.error}`);
  }
  const state = readSettingsDetailed();
  const overwriteAllowed = options.force === true || options.allowRepairCorrupt === true;
  if (state.conservative && !['corrupt', 'invalid', 'missing'].includes(state.reason)) {
    throw new Error(`设置保存失败：设置路径当前不可写（${state.reason}：${state.error || state.file}），未覆盖任何内容`);
  }
  if (state.conservative && !overwriteAllowed) {
    throw new Error(
      `设置保存失败：${state.error || '设置文件损坏'}；已进入保守模式并拒绝覆盖原配置。请先修复该文件，或显式确认覆盖（损坏副本会保留为 .corrupt-*）`,
    );
  }
  const file = settingsFile();
  const next = normalizeSettings({ ...state.settings, ...candidate });
  const stored = { schemaVersion: SETTINGS_SCHEMA, ...next };
  let text;
  try {
    text = `${JSON.stringify(stored, null, 2)}\n`;
  } catch (error) {
    throw new Error(`设置保存失败：${messageOf(error)}`);
  }
  try {
    // writeTextAtomic validates the existing primary with our schema before
    // keeping it as .bak and moves an unreadable file aside as .corrupt-*.
    writeTextAtomic(file, text, { validate: validateSettingsText });
  } catch (error) {
    const message = messageOf(error);
    throw new Error(message.startsWith('设置保存失败') ? message : `设置保存失败：${message}`);
  }
  return next;
}
