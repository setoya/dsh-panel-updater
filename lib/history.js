import { messageOf, writeTextAtomic, readJsonDetailed } from './util.js';
import { updateHistoryFile } from './paths.js';
import { aliasTarget } from './manifests.js';

function normalizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      id: typeof entry.id === 'string' ? entry.id.slice(0, 100) : '',
      name: typeof entry.name === 'string' ? entry.name.slice(0, 220) : '',
      from: typeof entry.from === 'string' ? entry.from.slice(0, 80) : '',
      to: typeof entry.to === 'string' ? entry.to.slice(0, 80) : '',
      at: Number.isFinite(entry.at) ? entry.at : 0,
      kind: ['registry', 'alias', 'release', 'rollback', 'restore'].includes(entry.kind) ? entry.kind : 'registry',
      application: typeof entry.application === 'string' ? entry.application.slice(0, 80) : null,
      rollbackable: entry.rollbackable === true,
      rolledBackAt: Number.isFinite(entry.rolledBackAt) ? entry.rolledBackAt : null,
      checkpointId: typeof entry.checkpointId === 'string' && /^[a-z0-9-]{6,64}$/i.test(entry.checkpointId) ? entry.checkpointId : null,
    }))
    .filter(
      (entry) =>
        entry.id &&
        entry.name &&
        entry.from &&
        entry.to &&
        (entry.kind === 'restore' || entry.from !== entry.to),
    )
    .slice(0, 100);
}

function readHistoryDetailed() {
  // A history file is a JSON array. Validation happens before a primary is
  // kept as .bak so an invalid array cannot overwrite the last good backup,
  // and repair rewrites a fully missing/corrupt primary from that backup.
  const result = readJsonDetailed(updateHistoryFile(), { validate: Array.isArray, repair: true });
  if (result.ok) {
    const entries = normalizeHistory(result.value);
    return { entries, ...result };
  }
  let warning = null;
  if (result.reason === 'permission' || result.reason === 'not-file' || result.reason === 'unreadable') {
    warning = `更新历史无法读取（${result.primaryError || result.reason}），本次不展示历史，且不会覆盖原文件`;
  } else if (result.reason === 'corrupt' || result.reason === 'invalid') {
    warning = `更新历史文件损坏且没有可用备份（${result.primaryError || result.reason}），原文件会在下次保存时保留为 .corrupt-*`;
  }
  return { entries: [], ...result, warning };
}

/** Read update history, falling back to the validated `.bak` copy. */
export function readUpdateHistory() {
  return readHistoryDetailed().entries;
}

/** Provenance for callers that want to warn instead of silently using a backup. */
export function updateHistoryStatus() {
  const state = readHistoryDetailed();
  return {
    file: updateHistoryFile(),
    source: state.source,
    reason: state.reason,
    recovered: state.recovered === true,
    repaired: state.repaired === true,
    warning: state.warning ?? null,
    error: state.ok ? null : state.primaryError ?? null,
    backupError: state.backupError ?? null,
  };
}

export function writeUpdateHistoryDetailed(entries) {
  if (!Array.isArray(entries)) return { ok: false, error: '更新历史不是数组' };
  try {
    writeTextAtomic(updateHistoryFile(), `${JSON.stringify(entries.slice(0, 100), null, 2)}\n`, {
      validate: (text) => {
        try {
          return Array.isArray(JSON.parse(text));
        } catch {
          return false;
        }
      },
    });
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
}

export function writeUpdateHistory(entries) {
  return writeUpdateHistoryDetailed(entries).ok;
}

/**
 * Record one applied update and report whether the audit trail was actually
 * persisted. Callers that surface updates to the user must not present a
 * failed history write as a normal success, even though the package update
 * itself already succeeded.
 */
export function recordUpdateHistoryResult({ name, from, to, sourceSpec, release, application, checkpointId = null }) {
  if (!name || !from || !to || from === to) {
    return { entry: null, ok: false, reason: 'skipped', warning: null };
  }
  const kind = release ? 'release' : aliasTarget(sourceSpec) && aliasTarget(sourceSpec).name !== name ? 'alias' : 'registry';
  const now = Date.now();
  const entry = {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    from,
    to,
    at: now,
    kind,
    application: application ?? null,
    rollbackable: kind === 'registry' || kind === 'alias',
    rolledBackAt: null,
    checkpointId,
  };
  const state = readHistoryDetailed();
  // History is append-only audit data. If the primary cannot be read and no
  // valid backup exists, a save would turn the only copy into a quarantine
  // file, so refuse instead of pretending the audit trail is intact.
  if (!state.ok && state.reason !== 'missing') {
    const unreadable = ['permission', 'not-file', 'unreadable'].includes(state.reason);
    if (unreadable) {
      return {
        entry: null,
        ok: false,
        reason: state.reason,
        warning: `更新已安装，但更新历史无法读取或写入（${state.primaryError || state.reason}），本次未记录历史，回滚入口不可用；原历史文件未被覆盖`,
      };
    }
    // corrupt/invalid without a backup: writeTextAtomic quarantines the
    // original; keep going with the fresh entry so the update is still
    // auditable, but the original bytes are preserved as .corrupt-*.
  }
  const entries = state.entries;
  entries.unshift(entry);
  const write = writeUpdateHistoryDetailed(entries);
  if (!write.ok) {
    return {
      entry: null,
      ok: false,
      reason: 'write-failed',
      warning: `更新已安装，但更新历史写入失败（${write.error}），本次未记录历史，回滚入口不可用；请检查 ${updateHistoryFile()} 后重新检查`,
    };
  }
  return { entry, ok: true, reason: 'ok', warning: null };
}

/** Record one applied update and return its audit entry (or null if not savable). */
export function recordUpdateHistory(args) {
  return recordUpdateHistoryResult(args).entry;
}

/** A rollback is offered only while the installed version still equals `to`. */
export function rollbackFor(entries, name, installed) {
  const hit = entries.find(
    (entry) => entry.name === name && entry.to === installed && entry.rollbackable && !entry.rolledBackAt,
  );
  return hit ? { from: hit.from, to: hit.to, at: hit.at, kind: hit.kind } : null;
}
