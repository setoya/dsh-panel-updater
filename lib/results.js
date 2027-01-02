import { pushError, report } from './report.js';
import { blockedVersions } from './manifests.js';
import { requiredHostRange } from './versions.js';
import { installedVersionOnDisk } from './checkpoints.js';
import { profileRoot } from './paths.js';
import { compareVersions } from './semver.js';
import { restorePointsFor, settleExternallyCurrent } from './restore.js';
import { settleUpdatedRow } from './rows.js';
import { pruneIgnoredVersions } from './ignore.js';
import { readUpdateHistory, rollbackFor } from './history.js';
import {
  installedPackageComplete,
  installIncompleteText,
  isAmbiguousUpdateFailure,
  reconcileFailedPackage,
  reconcileText,
} from './update-reconcile.js';
import { describeError } from './util.js';

/**
 * The Host's plugin-manager result contract (ChangeResult.application):
 * 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled'.
 * Anything else — a missing result, a string, an empty object, an unknown
 * status — is NOT a success. Treating it as one used to record failed
 * installs as updates.
 */
export const HOST_APPLICATIONS = new Set(['applied', 'restart-required', 'overridden', 'failed', 'cancelled']);
const APPLIED = new Set(['applied', 'restart-required']);

/**
 * Normalize one Host manager result into an explicit verdict.
 * Accepts the wrapped form (`{ result: ChangeResult }`) or the bare ChangeResult.
 * @returns {{ change: object|null, application: string|null, known: boolean, failed: boolean, cancelled: boolean, incompatible: boolean, code: string|null, diagnostic: string|null, message: string|null, text: string }}
 */
export function normalizeHostResult(raw) {
  const holder = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const wrapped =
    holder && holder.result && typeof holder.result === 'object' && !Array.isArray(holder.result)
      ? holder.result
      : holder;
  const change = wrapped && typeof wrapped === 'object' && !Array.isArray(wrapped) ? wrapped : null;
  const application = change && typeof change.application === 'string' ? change.application : null;
  const rawError = change && change.error;
  const error =
    rawError && typeof rawError === 'object' && !Array.isArray(rawError)
      ? rawError
      : rawError
        ? { message: String(rawError) }
        : null;
  const known = Boolean(change && HOST_APPLICATIONS.has(application));
  const described = describeError(error);
  const code = described.code || null;
  const diagnostic = described.diagnostic || null;
  const message = described.message || null;
  const text = described.text;
  const incompatible =
    code === 'incompatible-version' ||
    diagnostic === 'incompatible-version' ||
    Boolean(error && Array.isArray(error.incompatible) && error.incompatible.length > 0);
  const failed = !known || application === 'failed' || application === 'cancelled' || Boolean(error);
  return {
    change,
    application,
    known,
    failed,
    cancelled: application === 'cancelled',
    incompatible,
    code,
    diagnostic,
    message,
    name: described.name || null,
    cause: described.cause,
    text,
  };
}

/** True only for a Host-acknowledged successful change (applied or restart-required). */
export function changeApplied(raw) {
  const verdict = normalizeHostResult(raw);
  return verdict.known && APPLIED.has(verdict.application) && !verdict.failed;
}

/** A short human sentence for one failed change. */
export function failureText(raw, fallback = 'operation failed') {
  const verdict = normalizeHostResult(raw);
  if (!verdict.known && !verdict.text) return `${fallback}（宿主没有返回可确认的结果）`;
  if (verdict.cancelled) return '宿主取消了这次操作，未完成应用';
  const detail = verdict.diagnostic || verdict.message || verdict.code;
  if (!detail) return fallback;
  if (verdict.code === 'invalid-spec' && /not a version newer/i.test(detail)) {
    return `这个版本并不比已安装的版本新：${detail}`;
  }
  if (verdict.code === 'incompatible-version' || verdict.diagnostic === 'incompatible-version') {
    return `当前 DSH 与这个版本不兼容：${detail}`;
  }
  return detail;
}

/**
 * The verdict of one maintenance call (repair, dependency install, uninstall)
 * taken from a Host manager's ChangeResult. Only a Host-acknowledged
 * `applied` / `restart-required` without an error is a success. Cancelled,
 * overridden, failed, unknown and error-carrying results fail and say why; a
 * manager call that throws is left to the caller, which reports the exception
 * through `messageOf` and treats it as a failure too.
 * @param {unknown} raw
 * @param {string} subject  the operation in words, e.g. `重新启用插件 ${name}`
 * @returns {{ ok: boolean, application: string|null, error: string|null }}
 */
export function hostChangeOutcome(raw, subject = '操作') {
  const verdict = normalizeHostResult(raw);
  if (changeApplied(raw)) {
    return { ok: true, application: verdict.application, error: null };
  }
  const application = verdict.application ?? null;
  if (verdict.cancelled) {
    return {
      ok: false,
      application,
      error: `${subject}被宿主取消，未完成应用（cancelled）${verdict.text ? `：${verdict.text}` : ''}`,
    };
  }
  if (application === 'overridden') {
    const detail = verdict.diagnostic || verdict.message || verdict.code;
    return {
      ok: false,
      application,
      error: `${subject}的变更被更高优先级配置覆盖（overridden），未实际应用${detail ? `：${detail}` : ''}`,
    };
  }
  if (!verdict.known) {
    if (!verdict.text) {
      return { ok: false, application, error: `${subject}失败（宿主没有返回可确认的结果）` };
    }
    return {
      ok: false,
      application,
      error: `${subject}失败（宿主返回了无法确认的结果：${verdict.text}）`,
    };
  }
  return {
    ok: false,
    application,
    error: `${subject}失败：${failureText(raw, '宿主报告未完成')}`,
  };
}

async function readDiskVersion(name) {
  if (!name) return null;
  try {
    return await installedVersionOnDisk(profileRoot(), name);
  } catch {
    return null;
  }
}

/**
 * Record that the profile already carries `version` (installed by another
 * updater or by a previous attempt) without counting it as an update made
 * here: no history entry, current bucket, install sequence bumped, stale
 * ignored-version holds dropped.
 */
export async function settleExternal(name, version) {
  await settleExternallyCurrent(name, version);
  finishExternalSettlement(name, version);
}

/** Complete an external settlement that `supersededFailure` already wrote to the row. */
export function finishExternalSettlement(name, version) {
  pruneIgnoredVersions(name, version);
  report.installSeq = (report.installSeq ?? 0) + 1;
  return version;
}

/**
 * A Host compatibility refusal is a durable "blocked by host" state, not a
 * failed install: it must never trigger rollback or be retried every cycle.
 * Only the Host's explicit `incompatible-version` code / `incompatible` list
 * counts; free text mentioning the word is an ordinary failure.
 */
export async function applyIncompatibleUpdate(row, result, target) {
  if (!row) return false;
  const verdict = normalizeHostResult(result);
  if (!verdict.incompatible) return false;
  const change = verdict.change ?? {};
  // The Host's own verdict carries the unmet range and running version.
  const conflict = Array.isArray(change.error?.incompatible) ? change.error.incompatible[0] : null;
  const requirements = conflict?.requirements ?? {};
  const declared = requirements['engines.dsh'] ?? requirements['peerDependencies'] ?? null;
  const hostRuntime = conflict?.runtimeVersion ?? null;
  row.status = 'skipped';
  row.note = 'incompatible-host';
  row.requiresHost = declared ?? (await requiredHostRange(target, row.to));
  row.hostVersion = hostRuntime;
  blockedVersions.set(target, {
    version: row.to ?? null,
    requiresHost: row.requiresHost ?? null,
    hostVersion: row.hostVersion ?? null,
  });
  const range = row.requiresHost;
  const packageResult = change.packageResult;
  pushError(
    'update',
    target,
    row.to
      ? range
        ? `${row.to} 要求 DSH ${range}${hostRuntime ? `，当前 ${hostRuntime}` : ''}，已跳过升级`
        : `${row.to} 要求更高版本的 DSH，当前宿主不满足，已跳过升级`
      : `${target} 与当前 DSH 不兼容，已跳过`,
    packageResult?.output,
    {
      severity: 'warning',
      hint: range
        ? `这个版本需要 DSH ${range}（可能尚未标记为 latest 的预发布版本）。升级 DSH 后重新检查，升级按钮会自动恢复。`
        : '升级 DSH 后重新检查，升级按钮会自动恢复。',
    },
  );
  return true;
}

/**
 * Apply one manager result to a report row, reading the installed version
 * from disk for every success: a tag or registry pick is a request, not proof
 * of what package.json now contains.
 *
 * @returns 'updated' | 'current' (already on disk externally) | 'skipped' | 'failed' | 'incompatible'
 */
export async function applyUpdateResult(row, result, target, options = {}) {
  const { bundle = null, release = false, checkpointId = null, moveBucket = true } = options;
  const name = target ?? row?.name;
  if (!row) return 'failed';
  const verdict = normalizeHostResult(result);
  if (await applyIncompatibleUpdate(row, result, name)) return 'incompatible';
  if (!verdict.known || verdict.failed) {
    const reconciled = await reconcileFailedPackage(name, row.to, verdict.text, {
      ambiguous: verdict.cancelled || !verdict.known || isAmbiguousUpdateFailure(verdict),
    });
    if (reconciled.action === 'external') {
      await settleExternal(name, reconciled.version);
      return 'current';
    }
    const described = !verdict.known
      ? `宿主没有返回可确认的安装结果，无法确认 ${name} 是否已更新${verdict.text ? `：${verdict.text}` : ''}`
      : verdict.cancelled
        ? `宿主取消了 ${name} 的更新，未完成应用`
        : failureText(result, `update to ${row.to} failed`);
    if (reconciled.action === 'incomplete') {
      // The target directory exists but is not a usable plugin (for example
      // its declared entry file is missing). Never present that as "current"
      // or "updated", and do not silently replace it with the old version.
      const version = reconciled.version;
      row.to = version;
      row.status = 'failed';
      row.note = 'install-incomplete';
      row.rollback = rollbackFor(readUpdateHistory(), name, version);
      row.restorePoints = await restorePointsFor(name).catch(() => row.restorePoints ?? []);
      pushError(
        'update',
        name,
        `${described}；${installIncompleteText(name, version, reconciled.incomplete)}`,
        verdict.change?.packageResult?.output,
      );
      return 'failed';
    }
    if (reconciled.action === 'preserve') {
      // The operation genuinely failed/was cancelled or went unanswered. Keep
      // that verdict, but do not overwrite a complete target that another
      // updater (or an application whose acknowledgement was lost) left on
      // disk. A fresh check will turn the row into the accurate current state.
      const version = reconciled.version;
      row.from = version;
      row.to = version;
      row.status = 'failed';
      row.note = 'update-failed-preserved';
      row.rollback = rollbackFor(readUpdateHistory(), name, version);
      row.restorePoints = await restorePointsFor(name).catch(() => row.restorePoints ?? []);
      const detail = verdict.cancelled
        ? `宿主取消了 ${name} 的更新，未完成确认`
        : verdict.known
          ? failureText(result, `update to ${row.to} failed`)
          : `宿主没有返回可确认的安装结果${verdict.text ? `：${verdict.text}` : ''}`;
      pushError('update', name, `${detail}；${reconcileText.preserved(version)}`, verdict.change?.packageResult?.output);
      return 'failed';
    }
    row.status = 'failed';
    // The failing code travels in the error row; a raw enum must not reach the panel.
    row.note = null;
    pushError('update', name, described, verdict.change?.packageResult?.output);
    return 'failed';
  }
  if (verdict.application === 'overridden') {
    row.status = 'skipped';
    row.note = 'overridden';
    return 'skipped';
  }
  // applied / restart-required: confirm against disk.
  const onDisk = await readDiskVersion(name);
  const expected = String(row.to ?? '').trim();
  if (!onDisk) {
    row.status = 'failed';
    row.note = null;
    pushError('update', name, `宿主报告更新已应用，但无法从磁盘读取 ${name} 的安装版本，结果未确认`);
    return 'failed';
  }
  if (!expected) {
    row.status = 'failed';
    row.note = null;
    pushError('update', name, `宿主报告更新已应用，但没有预期的目标版本，结果未确认`);
    return 'failed';
  }
  const order = compareVersions(onDisk, expected);
  if (order === null || order === -1) {
    row.status = 'failed';
    row.note = null;
    pushError(
      'update',
      name,
      `宿主报告更新已应用，但磁盘上的版本 ${onDisk} 低于预期 ${expected}，结果未确认`,
    );
    return 'failed';
  }
  const complete = await installedPackageComplete(profileRoot(), name, onDisk);
  if (!complete.ok) {
    row.to = onDisk;
    row.status = 'failed';
    row.note = 'install-incomplete';
    row.restorePoints = await restorePointsFor(name).catch(() => row.restorePoints ?? []);
    pushError('update', name, `宿主报告更新已应用，但${installIncompleteText(name, onDisk, complete.reason)}`);
    return 'failed';
  }
  if (order === 1) {
    // Another updater moved past our target while this attempt ran.
    await settleExternal(name, onDisk);
    return 'current';
  }
  settleUpdatedRow(name, onDisk, verdict.application, { bundle, release, checkpointId, moveBucket });
  return 'updated';
}
