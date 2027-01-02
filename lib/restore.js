import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createCheckpoint, checkpointSummary, checkpointInternal as CI, declarationsSatisfiedByCheckpoint,
  installedMatchesCheckpoint, installedPackagePath, installedVersionOnDisk, listCheckpoints, PROFILE_DECLARATIONS,
  setCheckpointStatus, verifyCheckpoint,
} from './checkpoints.js';
import { messageOf, changeFailed, changeFailureText } from './util.js';
import { compareVersions } from './semver.js';
import { profileRoot } from './paths.js';
import { report } from './report.js';
import { aliasTarget } from './manifests.js';
import { npmArchiveSource } from './specs.js';
import { reinstallBundleVersion } from './install.js';
import { readUpdateHistory, rollbackFor } from './history.js';

export function checkpointKind(bundle, release = false) {
  if (release) return 'release';
  const source = String(bundle?.source ?? '');
  const alias = aliasTarget(source);
  if (alias?.name) return alias.name !== bundle.name ? 'alias' : 'registry';
  // Use an allowlist for npm installs. A copied folder or arbitrary URL is not
  // something the package manager can reconcile with its lockfile: never copy
  // a dev checkout as if it were a package, and never overwrite its source.
  const npmLike =
    bundle?.update !== 'git' &&
    (Boolean(npmArchiveSource(bundle)) ||
      source.startsWith(`npm:${bundle.name}@`) ||
      source.startsWith(`${bundle.name}@`) ||
      (source === '' && bundle?.update === 'registry'));
  if (!npmLike) {
    throw new Error('本地目录、Git 和普通 URL 安装不支持恢复点；只有 registry、npm 别名包和 Release 归档包可以保存与还原');
  }
  return 'registry';
}

/** Create a recoverable snapshot before touching an installed bundle. */
export async function makeCheckpoint(bundle, to, action = 'update', release = false, protectIds = []) {
  return createCheckpoint({
    profileDir: profileRoot(),
    name: bundle.name,
    expectedFrom: bundle.version,
    to,
    action,
    kind: checkpointKind(bundle, release),
    sourceSpec: bundle.source,
    protectIds,
  });
}

/**
 * Refresh the on-disk version immediately before taking a pre-upgrade snapshot.
 * Another updater (for example dsh-mobile-plugin) may have installed a newer
 * version after this cycle's listBundles() snapshot. Using that stale version
 * both refuses a valid safety point and can record a false history transition.
 */
export async function checkpointForUpdate(bundle, to, action = 'update', release = false) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const disk = await installedVersionOnDisk(profileRoot(), bundle.name).catch(() => null);
    const baseline = disk || bundle.version;
    if (disk && to) {
      const order = compareVersions(disk, to);
      // A disk ahead of the requested target is never downgraded, even when
      // listBundles() already reports that newer version (fresh listing, stale
      // row.to). A snapshot equal to the target only counts when the listing
      // was stale; otherwise this is a genuine no-op upgrade request.
      if (order === 1) return { alreadyCurrent: true, version: disk };
      if (disk !== bundle.version && (order === null || order === 0)) {
        return { alreadyCurrent: true, version: disk };
      }
    }
    try {
      const checkpoint = await makeCheckpoint({ ...bundle, version: baseline }, to, action, release);
      return { alreadyCurrent: false, version: baseline, checkpoint };
    } catch (error) {
      // The external updater can finish between the version read and the
      // snapshot check. Re-read once more instead of surfacing a false error.
      if (attempt < 2 && /已安装 .* 与待保护 .* 不一致/.test(messageOf(error))) continue;
      throw error;
    }
  }
  throw new Error('无法取得稳定的已安装版本');
}

/** Move a report row between the three counted buckets after an action. */
export function moveRowBucket(from, to) {
  const fields = { current: 'current', updated: 'updated', skipped: 'skipped' };
  if (fields[from]) report.counts[fields[from]] = Math.max(0, (report.counts[fields[from]] ?? 0) - 1);
  if (fields[to]) report.counts[fields[to]] = (report.counts[fields[to]] ?? 0) + 1;
}

/**
 * Another updater may reach the target while this panel still holds a stale
 * listBundles() snapshot. Treat that as a successful reconciliation: there is
 * nothing left to install and the old checkpoint must not be used to roll the
 * package back to a version that has already been superseded.
 */
export async function settleExternallyCurrent(name, version) {
  const row = (report.plugins ?? []).find((item) => item.name === name);
  if (!row) return;
  const previousStatus = row.status;
  row.from = version;
  row.to = version;
  row.status = 'current';
  row.note = 'updated-externally';
  delete row.ignoredVersion;
  row.rollback = rollbackFor(readUpdateHistory(), name, version);
  row.restorePoints = await restorePointsFor(name).catch(() => row.restorePoints ?? []);
  moveRowBucket(previousStatus, 'current');
}

/**
 * After a failed install, decide whether another updater has already put a
 * newer version on disk than the one this attempt targeted. Restoring the old
 * checkpoint then would silently downgrade a working install, so the row is
 * reconciled to what is actually installed instead of rolling back.
 *
 * A package still at exactly the target version only counts as externally
 * satisfied when the Host itself refused the install as "not a version newer":
 * a failed activation of our own install can also leave the target on disk,
 * and that case keeps the existing rollback contract.
 * @returns the on-disk version when rollback must be skipped, else null.
 */
export async function supersededFailure(name, target, failure = '') {
  const wanted = String(target ?? '').replace(/^v(?=\d)/i, '');
  if (!wanted) return null;
  const onDisk = await installedVersionOnDisk(profileRoot(), name).catch(() => null);
  if (!onDisk) return null;
  const order = compareVersions(onDisk, wanted);
  const alreadyNewer = /not[ -]a[ -]version[ -]newer/i.test(String(failure ?? ''));
  if (order === 1 || (alreadyNewer && order === 0)) {
    await settleExternallyCurrent(name, onDisk);
    return onDisk;
  }
  return null;
}

export async function restorePointsFor(name) {
  return (await listCheckpoints(profileRoot(), { name })).map(checkpointSummary);
}

/**
 * Put a restore point back. Prefer the Host's package manager (so its lockfile,
 * dependency links and live module graph stay coherent); verify what it really
 * installed, then fall back to the verified local file snapshot. The physical
 * fallback is explicitly restart-required because it cannot rebuild live fibers.
 */
export async function restorePoint(manager, name, checkpoint, bundle = null, options = {}) {
  if (!checkpoint || typeof checkpoint !== 'object' || typeof checkpoint.id !== 'string' || checkpoint.name !== name) {
    return {
      ok: false,
      id: checkpoint?.id,
      name,
      version: checkpoint?.from,
      mode: 'failed',
      outcome: 'failed',
      error: '恢复点与插件名称不匹配，未改动当前安装',
      restartRequired: false,
    };
  }
  try {
    await verifyCheckpoint(profileRoot(), checkpoint.id);
  } catch (error) {
    await setCheckpointStatus(profileRoot(), checkpoint.id, 'needs-recovery').catch(() => {});
    return {
      ok: false,
      id: checkpoint.id,
      name,
      version: checkpoint.from,
      mode: 'failed',
      outcome: 'failed',
      error: `${messageOf(error)}；未改动当前安装`,
      restartRequired: false,
    };
  }
  const current = await installedVersionOnDisk(profileRoot(), name);
  const to = typeof checkpoint.to === 'string' ? checkpoint.to : null;
  // A version strictly between the checkpoint's endpoints is an
  // intermediate release this update never recorded (for example installed by
  // another updater); it must not be overwritten silently. Endpoints and
  // versions outside the interval remain restorable (a user may explicitly
  // restore an older checkpoint while a newer release is installed), unless
  // the two endpoints cannot be ordered at all.
  if (current !== null && current !== checkpoint.from && current !== to && options.force !== true) {
    const vsFrom = compareVersions(current, checkpoint.from);
    const vsTo = to ? compareVersions(current, to) : null;
    const strictlyBetween = vsFrom !== null && vsTo !== null && vsFrom * vsTo < 0;
    const unknownRange = vsFrom === null || (to !== null && vsTo === null);
    if (strictlyBetween || unknownRange) {
      return {
        ok: false,
        id: checkpoint.id,
        name,
        version: checkpoint.from,
        current,
        mode: 'blocked',
        outcome: 'blocked',
        error: strictlyBetween
          ? `当前安装版本 ${current} 位于恢复点 ${checkpoint.from} → ${to} 之间（可能是其他更新器安装的中间版本）；默认拒绝覆盖，如确认覆盖请显式使用强制恢复（force）`
          : `无法确认当前安装版本 ${current} 与恢复点 ${checkpoint.from} → ${to ?? '未知'} 的关系；默认拒绝覆盖，如确认覆盖请显式使用强制恢复（force）`,
        restartRequired: false,
      };
    }
  }
  const packageAlreadyExact =
    current === checkpoint.from &&
    (await installedMatchesCheckpoint(profileRoot(), name, checkpoint.id).catch(() => false));
  const declarationsAlreadyExact = packageAlreadyExact
    ? await declarationsSatisfiedByCheckpoint(profileRoot(), checkpoint.id).catch(() => false)
    : false;
  const restoreUnrecorded = checkpoint.restore?.state === 'unrecorded';
  const alreadyExact =
    packageAlreadyExact &&
    declarationsAlreadyExact &&
    (checkpoint.status !== 'needs-recovery' || restoreUnrecorded);
  if (alreadyExact) {
    const at = Date.now();
    let statusWarning = null;
    if (checkpoint.status !== 'restored' || restoreUnrecorded) {
      try {
        await setCheckpointStatus(profileRoot(), checkpoint.id, 'restored', {
          restoredAt: at,
          ...(restoreUnrecorded
            ? { restore: { state: 'restored', at, outcome: 'already-restored' } }
            : {}),
        });
      } catch (error) {
        statusWarning = `已确认当前安装与恢复点一致，但恢复点状态写回失败：${messageOf(error)}`;
      }
    }
    if (!statusWarning && restoreUnrecorded) {
      await clearRestoreJournal(profileRoot(), checkpoint.id).catch(() => {});
    }
    return {
      ok: true,
      id: checkpoint.id,
      name,
      version: checkpoint.from,
      mode: 'already-present',
      alreadyPresent: true,
      restartRequired: false,
      ...(statusWarning ? { warning: statusWarning } : {}),
    };
  }
  // The package itself may already be the right bytes while an interrupted
  // install left a declaration file modified. Restore the verified snapshot
  // (including declarations) instead of reporting "already present".
  if (packageAlreadyExact && !declarationsAlreadyExact) {
    try {
      const restored = await restoreCheckpointFiles(profileRoot(), checkpoint.id);
      return {
        ...restored,
        mode: 'verified-files',
        restartRequired: true,
      };
    } catch (error) {
      const outcome = error?.outcome || 'failed';
      if (!(error?.rollbackComplete || error?.untouched || outcome === 'partial' || outcome === 'needs-manual')) {
        await setCheckpointStatus(profileRoot(), checkpoint.id, 'needs-recovery').catch(() => {});
      }
      return {
        ok: false,
        id: checkpoint.id,
        name,
        version: checkpoint.from,
        mode: outcome === 'partial' ? 'partial' : outcome === 'needs-manual' ? 'needs-manual' : 'failed',
        outcome,
        ...(outcome === 'partial' ? { partial: true, complete: false, skipped: error?.skipped ?? [] } : {}),
        error: `恢复点声明文件还原失败：${messageOf(error)}`,
        restartRequired: error?.restartRequired ?? true,
      };
    }
  }
  let managerFailure = null;
  if (manager && (checkpoint.kind === 'registry' || checkpoint.kind === 'alias')) {
    const alias = aliasTarget(checkpoint.sourceSpec);
    const lookupName = alias?.name || name;
    const spec =
      checkpoint.kind === 'alias' && alias?.name && alias.name !== name
        ? `${name}@npm:${alias.name}@${checkpoint.from}`
        : `${lookupName}@${checkpoint.from}`;
    try {
      const working = bundle || { name, version: current, source: checkpoint.sourceSpec };
      const outcome = await reinstallBundleVersion(manager, name, working, spec);
      const change = outcome?.result ?? {};
      if (changeFailed(change)) {
        managerFailure = changeFailureText(change, '宿主恢复失败');
      }
    } catch (error) {
      managerFailure = messageOf(error);
    }
  } else if (manager && checkpoint.kind === 'release' && checkpoint.sourceSpec) {
    try {
      const removal = await manager.removeBundle(name);
      if (changeFailed(removal)) {
        managerFailure = changeFailureText(removal, '无法移除未完成的版本');
      } else {
        const installed = await manager.installBundle(checkpoint.sourceSpec);
        if (changeFailed(installed)) {
          managerFailure = changeFailureText(installed, '无法重新安装恢复包');
        }
      }
    } catch (error) {
      managerFailure = messageOf(error);
    }
  }
  const verified = await installedVersionOnDisk(profileRoot(), name);
  if (verified === checkpoint.from) {
    // A manager can report success (and even write the requested version
    // string) while the package tree is partial or corrupted. Only call this
    // restored when the installed files match the verified snapshot.
    const exact = await installedMatchesCheckpoint(profileRoot(), name, checkpoint.id).catch(() => false);
    const declarationsExact = exact
      ? await declarationsSatisfiedByCheckpoint(profileRoot(), checkpoint.id).catch(() => false)
      : false;
    if (exact && declarationsExact) {
      const at = Date.now();
      let statusWarning = null;
      try {
        await setCheckpointStatus(profileRoot(), checkpoint.id, 'restored', {
          restoredAt: at,
          restore: { state: 'restored', at, outcome: 'restored' },
        });
      } catch (error) {
        statusWarning = `宿主已恢复安装与声明，但恢复点状态写回失败：${messageOf(error)}`;
      }
      if (!statusWarning) {
        // A retried restore may still carry the journal of an interrupted
        // transaction. The manager result and both digests are verified, so
        // the old backup and journal must not keep overriding the status.
        await clearRestoreJournal(profileRoot(), checkpoint.id).catch(() => {});
      }
      return {
        ok: true,
        id: checkpoint.id,
        name,
        version: checkpoint.from,
        mode: 'package-manager',
        restartRequired: checkpoint.kind === 'release',
        application: 'applied',
        ...(statusWarning ? { warning: statusWarning } : {}),
      };
    }
    if (exact && !declarationsExact) {
      managerFailure = managerFailure
        ? `${managerFailure}；宿主写入了 ${name}@${checkpoint.from}，但配置声明与恢复点不一致`
        : `宿主写入了 ${name}@${checkpoint.from}，但配置声明与恢复点不一致`;
    } else {
      managerFailure = managerFailure
      ? `${managerFailure}；宿主写入了 ${name}@${checkpoint.from}，但文件摘要与恢复点不一致`
      : `宿主写入了 ${name}@${checkpoint.from}，但文件摘要与恢复点不一致`;
    }
  }
  try {
    const restored = await restoreCheckpointFiles(profileRoot(), checkpoint.id);
    return {
      ...restored,
      mode: 'verified-files',
      restartRequired: true,
      ...(managerFailure ? { warning: managerFailure } : {}),
    };
  } catch (error) {
    const outcome = error?.outcome || 'failed';
    if (!(error?.rollbackComplete || error?.untouched || outcome === 'partial' || outcome === 'needs-manual')) {
      await setCheckpointStatus(profileRoot(), checkpoint.id, 'needs-recovery').catch(() => {});
    }
    return {
      ok: false,
      id: checkpoint.id,
      name,
      version: checkpoint.from,
      mode: outcome === 'partial' ? 'partial' : outcome === 'needs-manual' ? 'needs-manual' : 'failed',
      outcome,
      ...(outcome === 'partial' ? { partial: true, complete: false, skipped: error?.skipped ?? [] } : {}),
      ...(error?.rollbackComplete ? { rollbackComplete: true } : {}),
      error: `${managerFailure ? `包管理器恢复失败：${managerFailure}；` : ''}恢复点文件还原也失败：${messageOf(error)}`,
      restartRequired: error?.restartRequired ?? true,
    };
  }
}

// --------------------------------------------------- self-update hand-off --

/**
 * A registry-installed updater replaces itself through the Host's HMR path.
 * Its old module can therefore stop receiving UI updates before the install
 * promise settles. Persist the attempt so the reloaded instance can confirm
 * success (or explain a restored, failed install) exactly once. This file
 * carries only versions, a phase, and a diagnostic — never a token or path.
 */

// --------------------------------------------------- restore transaction --
const { rootOf, readMetaByDir, writeMeta, sha256, digestTree, normalizeRestoreInfo, writeTextAtomic, analyzeDeclaration, copyPackageTree } = CI;

function journalTextValid(text, id) {
  try {
    const raw = JSON.parse(text);
    return Boolean(raw) && raw.schema === CI.RESTORE_SCHEMA && raw.id === id && typeof raw.phase === 'string';
  } catch { return false; }
}

function writeJournal(dir, journal) {
  writeTextAtomic(join(dir, CI.RESTORE_JOURNAL), `${JSON.stringify(journal, null, 2)}\n`, {
    validate: (previous) => journalTextValid(previous, journal.id), skipBackup: true, quarantineCorrupt: true,
  });
}

function tempDeclarationPath(profileDir, file, id, nonce, kind = 'restore') {
  return join(profileDir, `.${file}.dsh-updater-${kind}-${id}-${nonce}`);
}

async function digestMatches(root, expected) {
  try {
    const actual = await digestTree(root);
    return actual.files === expected.files && actual.bytes === expected.bytes && actual.sha256 === expected.sha256;
  } catch { return false; }
}

async function pathInfo(path) {
  return lstat(path).catch((error) => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
}

function manualError(message, backupDir) {
  const error = new Error(message);
  error.outcome = 'needs-manual';
  error.needsManual = true;
  error.restartRequired = true;
  error.backupDir = backupDir;
  return error;
}

/** Roll back a partial restore. Paths are recomputed from validated metadata and the journal nonce. */
async function rollbackRestoreTransaction(profileDir, meta, journal) {
  const root = rootOf(profileDir);
  const dir = join(root, meta.id);
  const destination = installedPackagePath(profileDir, meta.name);
  const backupDir = join(dir, CI.RESTORE_BACKUP_DIR);
  const nonce = typeof journal.nonce === 'string' && /^[a-f0-9]{4,64}$/.test(journal.nonce) ? journal.nonce : null;
  const staging = nonce ? `${destination}.dsh-updater-restore-${meta.id}-${nonce}` : null;
  const errors = [];
  const declarations = Array.isArray(journal.declarations) ? journal.declarations : [];
  try { await writeJournal(dir, { ...journal, phase: 'rolling-back' }); } catch { /* on-disk phase still marks interruption */ }
  for (const item of [...declarations].reverse()) {
    if (!item || typeof item.file !== 'string' || !PROFILE_DECLARATIONS.includes(item.file)) continue;
    if (item.action !== 'merge' && item.action !== 'safe-replace') continue;
    const targetPath = join(profileDir, item.file);
    try {
      let currentHash = null;
      try {
        const info = await lstat(targetPath);
        if (info.isSymbolicLink()) throw new Error('目标变成了符号链接');
        if (!info.isFile()) throw new Error('目标不是普通文件');
        currentHash = sha256(await readFile(targetPath));
      } catch (error) { if (error?.code !== 'ENOENT') throw error; }
      const previousHash = typeof item.previousHash === 'string' ? item.previousHash : null;
      if (previousHash === null) {
        if (currentHash !== null) await rm(targetPath, { force: true });
        continue;
      }
      if (currentHash === previousHash) continue;
      let backupBytes;
      try { backupBytes = await readFile(join(backupDir, 'declarations', item.file)); }
      catch (error) { throw new Error(`缺少声明备份（${error?.message || error}）`); }
      if (sha256(backupBytes) !== previousHash) throw new Error('声明备份校验失败');
      const temporary = tempDeclarationPath(profileDir, item.file, meta.id, nonce || 'unknown', 'rollback');
      await writeFile(temporary, backupBytes, Number.isInteger(item.mode) ? { mode: item.mode } : undefined);
      await rename(temporary, targetPath);
    } catch (error) { errors.push(`${item.file}: ${error?.message || error}`); }
  }
  try {
    const backupPackage = join(backupDir, 'package');
    const backupInfo = await pathInfo(backupPackage);
    const original = journal.originalDigest && typeof journal.originalDigest.sha256 === 'string' ? journal.originalDigest : null;
    if (backupInfo) {
      if (!backupInfo.isDirectory()) throw new Error('恢复前插件备份不是目录');
      if (await pathInfo(destination)) await rm(destination, { recursive: true, force: true });
      await rename(backupPackage, destination);
    } else {
      const destInfo = await pathInfo(destination);
      if (original) {
        if (!destInfo) throw new Error('原始插件目录缺失且没有备份');
        if (!(await digestMatches(destination, original))) throw new Error('当前插件目录既不是恢复前版本，也没有可用备份');
      } else if (destInfo) {
        if (!(await digestMatches(destination, meta.package))) throw new Error('无法确认安装目录是本次还原创建的副本，已拒绝删除');
        await rm(destination, { recursive: true, force: true });
      }
    }
    const restoredInfo = await pathInfo(destination);
    if (original) {
      if (!restoredInfo || !(await digestMatches(destination, original))) throw new Error('回滚后的插件摘要与恢复前不一致');
    } else if (restoredInfo) throw new Error('回滚后仍存在插件目录（恢复前原本不存在）');
  } catch (error) { errors.push(`插件目录: ${error?.message || error}`); }
  if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
  if (nonce) for (const item of declarations) {
    if (!item || typeof item.file !== 'string' || !PROFILE_DECLARATIONS.includes(item.file)) continue;
    await rm(tempDeclarationPath(profileDir, item.file, meta.id, nonce), { force: true }).catch(() => {});
    await rm(tempDeclarationPath(profileDir, item.file, meta.id, nonce, 'rollback'), { force: true }).catch(() => {});
  }
  if (errors.length > 0) {
    try { await writeJournal(dir, { ...journal, phase: 'manual', error: errors.join('；').slice(0, 1000) }); } catch { /* still detected as interrupted */ }
    return { ok: false, errors };
  }
  try {
    const { meta: currentMeta } = await readMetaByDir(root, meta.id);
    const base = { ...currentMeta };
    delete base.restore;
    const previousStatus = ['ready', 'needs-recovery', 'restored'].includes(journal.previousStatus) ? journal.previousStatus : 'ready';
    const next = { ...base, status: previousStatus, restoredAt: Number.isFinite(journal.previousRestoredAt) ? journal.previousRestoredAt : null };
    const previousRestore = normalizeRestoreInfo(journal.previousRestore);
    if (previousRestore) next.restore = previousRestore;
    writeMeta(dir, next);
  } catch (error) { return { ok: false, errors: [`恢复点状态回写失败：${error?.message || error}`] }; }
  await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
  await rm(backupDir, { recursive: true, force: true }).catch(() => {});
  return { ok: true, errors: [] };
}

/** Read the effective restore state for one checkpoint. */
export async function inspectRestoreState(profileDir, id) {
  const { meta, journal } = await readMetaByDir(rootOf(profileDir), id);
  return {
    status: meta.status,
    restore: meta.restore ?? null,
    journal: journal ? {
      phase: journal.phase,
      startedAt: Number.isFinite(journal.startedAt) ? journal.startedAt : null,
      error: typeof journal.error === 'string' ? journal.error : null,
    } : null,
  };
}

/** Attempt to recover an interrupted restore transaction without starting a new restore. */
export async function recoverInterruptedRestore(profileDir, id) {
  const root = rootOf(profileDir);
  const { meta, journal } = await readMetaByDir(root, id);
  if (!journal) {
    if (meta.restore?.state === 'partial') {
      return { ok: false, partial: true, status: meta.status, error: '恢复点为部分完成状态，请检查后重试恢复' };
    }
    if (meta.status === 'needs-recovery') {
      return { ok: false, needsManual: true, status: meta.status, error: '恢复点缺少恢复日志，无法自动回滚；请检查现场后重试恢复或强制丢弃' };
    }
    return { ok: true, recovered: false, status: meta.status };
  }
  if (journal.phase === 'partial') return { ok: false, partial: true, status: meta.status, error: '恢复点为部分完成状态，请检查后重试恢复' };
  if (journal.phase === 'manual' || journal.phase === 'rollback-failed') {
    return { ok: false, needsManual: true, status: meta.status, error: journal.error || '上一次恢复需要人工检查' };
  }
  const dir = join(root, id);
  const backupDir = join(dir, CI.RESTORE_BACKUP_DIR);
  const installed = await installedMatchesCheckpoint(profileDir, meta.name, id).catch(() => false);
  const declarations = await declarationsSatisfiedByCheckpoint(profileDir, id).catch(() => false);
  if (journal.phase === 'unrecorded' && installed && declarations) {
    try {
      await setCheckpointStatus(profileDir, id, 'restored', {
        restoredAt: Date.now(),
        restore: { state: 'restored', at: Date.now(), outcome: 'restored' },
      });
      await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
      return { ok: true, recovered: true, status: 'restored' };
    } catch (error) {
      return { ok: false, needsManual: true, status: meta.status, error: error?.message || String(error) };
    }
  }
  const result = await rollbackRestoreTransaction(profileDir, meta, journal);
  return result.ok
    ? { ok: true, recovered: true, status: journal.previousStatus ?? 'ready' }
    : { ok: false, needsManual: true, errors: result.errors, error: result.errors.join('；') };
}

/** Remove the restore journal and pre-restore backup after a verified finalization. */
export async function clearRestoreJournal(profileDir, id) {
  const dir = join(rootOf(profileDir), id);
  await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
  await rm(join(dir, CI.RESTORE_BACKUP_DIR), { recursive: true, force: true }).catch(() => {});
}

/**
 * Verify and restore a checkpoint. The operation is transactional: declaration
 * files are scoped to the target package and conflicts are left untouched; a
 * journal records the pre-restore state; success is never reported while the
 * checkpoint remains needs-recovery.
 */
export async function restoreCheckpointFiles(profileDir, id, options = {}) {
  const root = rootOf(profileDir);
  const dir = join(root, id);
  const backupDir = join(dir, CI.RESTORE_BACKUP_DIR);
  const meta = await verifyCheckpoint(profileDir, id);
  const { journal: existing } = await readMetaByDir(root, id);
  if (existing) {
    if (existing.phase === 'manual' || existing.phase === 'rollback-failed') {
      throw manualError(`上一次恢复未完整回滚，已保留现场（${backupDir}）：${existing.error || '需要人工检查'}`, backupDir);
    }
    if (existing.phase === 'partial') {
      await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
      await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    } else if (existing.phase === 'unrecorded') {
      const installed = await installedMatchesCheckpoint(profileDir, meta.name, id).catch(() => false);
      const declarations = await declarationsSatisfiedByCheckpoint(profileDir, id).catch(() => false);
      if (installed && declarations) {
        try {
          await setCheckpointStatus(profileDir, id, 'restored', {
            restoredAt: Date.now(), restore: { state: 'restored', at: Date.now(), outcome: 'restored' },
          });
        } catch (error) {
          const failure = manualError(`恢复文件已就位，但恢复点状态回写失败：${error?.message || error}`, backupDir);
          failure.outcome = 'unrecorded';
          failure.complete = true;
          throw failure;
        }
        await clearRestoreJournal(profileDir, id);
        return {
          ok: true, id, name: meta.name, version: meta.from, files: meta.package.files, bytes: meta.package.bytes,
          declarations: [], restartRequired: true, complete: true, outcome: 'restored', alreadyRestored: true,
        };
      }
      const rollback = await rollbackRestoreTransaction(profileDir, meta, existing);
      if (!rollback.ok) throw manualError(`上一次恢复中断且回滚失败，已保留现场：${rollback.errors.join('；')}`, backupDir);
    } else {
      const rollback = await rollbackRestoreTransaction(profileDir, meta, existing);
      if (!rollback.ok) throw manualError(`上一次恢复中断且回滚失败，已保留现场：${rollback.errors.join('；')}`, backupDir);
    }
  }
  const destination = installedPackagePath(profileDir, meta.name);
  const destInfo = await pathInfo(destination);
  if (destInfo?.isSymbolicLink()) { const error = new Error('安装目录是符号链接，无法安全还原'); error.untouched = true; throw error; }
  if (destInfo && !destInfo.isDirectory()) { const error = new Error('安装路径不是目录，无法安全还原'); error.untouched = true; throw error; }
  let originalDigest = null;
  if (destInfo) {
    try { originalDigest = await digestTree(destination); }
    catch (error) {
      const failure = new Error(`无法读取当前安装目录，已取消还原：${error?.message || error}`);
      failure.untouched = true;
      throw failure;
    }
  }
  const files = PROFILE_DECLARATIONS.filter((file) => Object.prototype.hasOwnProperty.call(meta.configHashes, file) || (meta.absentDeclarations ?? []).includes(file));
  const snapshots = new Map();
  let declarationsBytes = 0;
  for (const file of files) {
    if (!Object.prototype.hasOwnProperty.call(meta.configHashes, file)) { snapshots.set(file, null); continue; }
    let bytes;
    try { bytes = await readFile(join(dir, 'config', file)); }
    catch { const error = new Error(`恢复点缺少配置声明 ${file}`); error.untouched = true; throw error; }
    if (sha256(bytes) !== meta.configHashes[file]) {
      const error = new Error(`恢复点配置声明 ${file} 校验失败`);
      error.untouched = true;
      throw error;
    }
    snapshots.set(file, bytes);
    declarationsBytes += bytes.length;
  }
  let available = null;
  if (Number.isFinite(options.availableBytes)) available = options.availableBytes;
  else if (options.checkSpace !== false) {
    try { const stats = await statfs(profileDir); available = Number(stats.bavail) * Number(stats.bsize); }
    catch { available = null; }
  }
  const required = meta.package.bytes + declarationsBytes * 2 + 2 * 1024 * 1024;
  if (Number.isFinite(available) && available < required) {
    const error = new Error(`磁盘可用空间不足，无法安全还原：需要约 ${required} 字节，当前可用 ${Math.max(0, Math.floor(available))} 字节`);
    error.code = 'ENOSPC';
    error.untouched = true;
    throw error;
  }
  const nonce = randomBytes(4).toString('hex');
  const writeItems = [];
  const skipped = [];
  try {
    if (options.declarations !== false) {
      for (const file of files) {
        const analysis = await analyzeDeclaration(profileDir, meta, file, snapshots.get(file));
        if (analysis.action === 'conflict') { skipped.push({ file, reason: analysis.reason }); continue; }
        if (analysis.action === 'unchanged') continue;
        writeItems.push({
          file, action: analysis.action, existed: analysis.existed, mode: analysis.mode,
          previous: analysis.previous, previousHash: analysis.previousHash, bytes: analysis.bytes,
          targetHash: sha256(analysis.bytes),
        });
      }
    }
  } catch (error) { error.untouched = true; throw error; }
  const journal = {
    schema: CI.RESTORE_SCHEMA, id, name: meta.name, startedAt: Date.now(), phase: 'preparing',
    previousStatus: meta.status, previousRestore: meta.restore ?? null, previousRestoredAt: meta.restoredAt ?? null,
    originalDigest, nonce,
    declarations: writeItems.map((item) => ({
      file: item.file, action: item.action, existed: item.existed, mode: item.mode,
      previousHash: item.previousHash, targetHash: item.targetHash,
    })),
    skipped: skipped.map((item) => item.file),
  };
  try {
    await rm(backupDir, { recursive: true, force: true });
    await writeJournal(dir, journal);
  } catch (error) {
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    const failure = new Error(`无法写入恢复事务日志，已取消还原：${error?.message || error}`);
    failure.untouched = true;
    throw failure;
  }
  const staging = `${destination}.dsh-updater-restore-${id}-${nonce}`;
  const cleanupPreparation = async () => {
    for (const item of writeItems) {
      await rm(tempDeclarationPath(profileDir, item.file, id, nonce), { force: true }).catch(() => {});
    }
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
  };
  try {
    if (writeItems.length > 0) await mkdir(join(backupDir, 'declarations'), { recursive: true });
    for (const item of writeItems) {
      if (item.previous !== null) {
        await writeFile(join(backupDir, 'declarations', item.file), item.previous);
        const saved = await readFile(join(backupDir, 'declarations', item.file));
        if (sha256(saved) !== item.previousHash) throw new Error(`恢复前声明备份校验失败：${item.file}`);
      }
      const temporary = tempDeclarationPath(profileDir, item.file, id, nonce);
      await writeFile(temporary, item.bytes, Number.isInteger(item.mode) ? { mode: item.mode } : undefined);
      if (sha256(await readFile(temporary)) !== item.targetHash) throw new Error(`临时声明文件写入校验失败：${item.file}`);
    }
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    await copyPackageTree(join(dir, 'package'), staging);
    if (!(await digestMatches(staging, meta.package))) throw new Error('暂存的还原文件与恢复点摘要不一致，已取消');
    journal.phase = 'prepared';
    await writeJournal(dir, journal);
  } catch (error) {
    await cleanupPreparation();
    const failure = new Error(`准备还原失败，未改动当前安装：${error?.message || error}`);
    failure.untouched = true;
    failure.code = error?.code;
    throw failure;
  }
  try {
    journal.phase = 'replacing-package';
    await writeJournal(dir, journal);
    if (destInfo) {
      await mkdir(backupDir, { recursive: true });
      await rename(destination, join(backupDir, 'package'));
    }
    await rename(staging, destination);
    journal.phase = 'replacing-declarations';
    await writeJournal(dir, journal);
    for (const item of writeItems) {
      await rename(tempDeclarationPath(profileDir, item.file, id, nonce), join(profileDir, item.file));
    }
    journal.phase = 'verifying';
    await writeJournal(dir, journal);
    if (!(await digestMatches(destination, meta.package))) throw new Error('还原后的安装文件与恢复点摘要不一致');
    for (const item of writeItems) {
      const written = await readFile(join(profileDir, item.file));
      if (sha256(written) !== item.targetHash) throw new Error(`还原后的配置声明 ${item.file} 与预期内容不一致`);
    }
    if (skipped.length === 0 && options.declarations !== false && !(await declarationsSatisfiedByCheckpoint(profileDir, id))) {
      throw new Error('还原后的配置声明仍与恢复点不一致');
    }
  } catch (error) {
    const rollback = await rollbackRestoreTransaction(profileDir, meta, journal);
    if (rollback.ok) {
      const failure = new Error(`恢复失败，已回滚到恢复前状态：${error?.message || error}`);
      failure.outcome = 'failed';
      failure.rollbackComplete = true;
      failure.restartRequired = false;
      throw failure;
    }
    const failure = new Error(`恢复失败且回滚不完整，已保留现场（${backupDir}）：${error?.message || error}；回滚错误：${rollback.errors.join('；')}`);
    failure.outcome = 'needs-manual';
    failure.needsManual = true;
    failure.rollbackComplete = false;
    failure.restartRequired = true;
    failure.backupDir = backupDir;
    throw failure;
  }
  const restoredConfigs = writeItems.map((item) => item.file);
  if (skipped.length > 0) {
    const skippedFiles = skipped.map((item) => item.file);
    const detail = skipped.map((item) => `${item.file}（${item.reason}）`).join('；');
    const message = `插件文件已还原，但以下配置声明与恢复点不一致且未覆盖，已保留当前内容与恢复前备份（${backupDir}）：${detail}`;
    let statusWarning = '';
    try { await writeJournal(dir, { ...journal, phase: 'partial', skipped: skippedFiles }); } catch { /* journal still marks recovery */ }
    try {
      await setCheckpointStatus(profileDir, id, 'needs-recovery', {
        restore: { state: 'partial', at: Date.now(), skipped: skippedFiles, message: message.slice(0, 500) },
      });
      await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
    } catch (error) { statusWarning = `；且无法写回恢复点状态：${error?.message || error}`; }
    const failure = new Error(`${message}${statusWarning}`);
    failure.outcome = 'partial';
    failure.partial = true;
    failure.complete = false;
    failure.skipped = skippedFiles;
    failure.restartRequired = true;
    failure.backupDir = backupDir;
    throw failure;
  }
  const at = Date.now();
  let statusError = null;
  try {
    await setCheckpointStatus(profileDir, id, 'restored', {
      restoredAt: at, restore: { state: 'restored', at, outcome: 'restored' },
    });
  } catch (error) { statusError = error; }
  if (!statusError) {
    await rm(join(dir, CI.RESTORE_JOURNAL), { force: true }).catch(() => {});
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
  } else {
    try {
      await writeJournal(dir, { ...journal, phase: 'unrecorded', error: `恢复点状态写回失败：${statusError?.message || statusError}` });
    } catch { /* keep whatever phase is already on disk */ }
  }
  const warning = statusError ? `插件文件与配置声明已还原，但恢复点状态写回失败：${statusError?.message || statusError}` : undefined;
  return {
    ok: true, id, name: meta.name, version: meta.from, files: meta.package.files, bytes: meta.package.bytes,
    declarations: restoredConfigs, restartRequired: true, complete: true, outcome: 'restored',
    ...(warning ? { warning } : {}),
  };
}
