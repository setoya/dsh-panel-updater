import { unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_DETAIL } from './constants.js';
import { writeTextAtomic, readJsonDetailed } from './util.js';
import { profileRoot } from './paths.js';

export function selfUpdateStateFile() {
  return join(profileRoot(), 'dsh-updater-self-update.json');
}

function validateSelfUpdateValue(stored) {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    return { ok: false, error: '自更新状态不是 JSON 对象' };
  }
  if (!['pending', 'succeeded', 'failed'].includes(stored.phase)) {
    return { ok: false, error: '自更新状态 phase 无效' };
  }
  if (typeof stored.from !== 'string' || typeof stored.to !== 'string') {
    return { ok: false, error: '自更新状态缺少 from/to' };
  }
  return { ok: true };
}

function validateSelfUpdateText(text) {
  try {
    return validateSelfUpdateValue(JSON.parse(text)).ok;
  } catch {
    return false;
  }
}

export function writeSelfUpdateState(state) {
  const phase = ['pending', 'succeeded', 'failed'].includes(state?.phase) ? state.phase : 'failed';
  const clean = {
    from: String(state?.from ?? '').slice(0, 80),
    to: String(state?.to ?? '').slice(0, 80),
    at: Number.isFinite(state?.at) ? state.at : Date.now(),
    phase,
    application: typeof state?.application === 'string' ? state.application.slice(0, 80) : null,
    error: typeof state?.error === 'string' && state.error ? state.error.slice(0, MAX_DETAIL) : null,
    consumed: state?.consumed === true,
  };
  try {
    // Validate the previous primary with the real schema before it becomes
    // `.bak`; a schema-invalid primary is quarantined rather than replacing
    // the last valid backup.
    writeTextAtomic(selfUpdateStateFile(), `${JSON.stringify(clean, null, 2)}\n`, {
      validate: validateSelfUpdateText,
    });
  } catch {
    /* the update itself can still succeed if the profile is read-only */
  }
  return clean;
}

/** Forget a pending hand-off when the HMR attempt was never actually started. */
export function clearSelfUpdateState() {
  for (const file of [selfUpdateStateFile(), `${selfUpdateStateFile()}.bak`]) {
    try {
      unlinkSync(file);
    } catch {
      /* an absent hand-off is already the desired state */
    }
  }
}

function readStateDetailed() {
  const result = readJsonDetailed(selfUpdateStateFile(), { validate: validateSelfUpdateValue, repair: true });
  if (!result.ok) return { state: null, ...result };
  const stored = result.value;
  const state = {
    from: stored.from.slice(0, 80),
    to: stored.to.slice(0, 80),
    at: Number.isFinite(stored.at) ? stored.at : 0,
    phase: stored.phase,
    application: typeof stored.application === 'string' ? stored.application.slice(0, 80) : null,
    error: typeof stored.error === 'string' ? stored.error.slice(0, MAX_DETAIL) : null,
    consumed: stored.consumed === true,
  };
  return { state, ...result };
}

/** Read the persisted hand-off without changing it. */
export function readSelfUpdateState() {
  return readStateDetailed().state;
}

/**
 * Provenance for the self-update hand-off. A valid `.bak` is promoted after
 * the bad primary is quarantined, so callers can warn once instead of
 * silently trusting a stale backup forever.
 */
export function selfUpdateStatus() {
  const state = readStateDetailed();
  return {
    file: selfUpdateStateFile(),
    present: state.ok === true,
    source: state.source,
    reason: state.reason,
    recovered: state.recovered === true,
    repaired: state.repaired === true,
    corruptPath: state.corruptPath ?? null,
    error: state.ok ? null : state.primaryError ?? null,
    backupError: state.backupError ?? null,
  };
}

/** Read an unread hand-off once, then mark it read for this and later reloads. */
export function consumeSelfUpdateState() {
  const stored = readSelfUpdateState();
  if (!stored || stored.consumed) return null;
  writeSelfUpdateState({ ...stored, consumed: true });
  return { ...stored, consumed: true };
}

/** A consumed failure/interruption still describes the last real attempt until a retry succeeds. */
export function lastSelfUpdateFailure() {
  const stored = readSelfUpdateState();
  return stored && ['failed', 'pending'].includes(stored.phase) ? stored : null;
}
