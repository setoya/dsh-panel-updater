import { installedVersionOnDisk, checkpointSummary, getCheckpoint, setCheckpointStatus, deleteCheckpoint, verifyCheckpoint, installedMatchesCheckpoint, declarationsSatisfiedByCheckpoint } from './checkpoints.js';
import { readUpdateHistory, writeUpdateHistory } from './history.js';
import { reinstallBundleVersion } from './install.js';
import { aliasInstallSpec } from './manifests.js';
import { profileRoot } from './paths.js';
import { report } from './report.js';
import { makeCheckpoint, moveRowBucket, restorePointsFor, restorePoint } from './restore.js';
import { failureText, normalizeHostResult } from './results.js';
import { compareVersions } from './semver.js';
import { readSettings, writeSettings } from './settings.js';
import { rollbackSourceInfo } from './specs.js';
import { messageOf } from './util.js';
import { publishedRollbackCandidates } from './versions.js';

export async function rollbackOptions(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi, selfUpdateable } = ac;
  const A = env.activation;
    const info = rollbackSourceInfo(bundle);
    if (!info) {
      return {
        ok: false,
        status: 'unsupported',
        error: '这个插件不是从 npm registry 安装的，没有可回滚的已发布版本',
      };
    }
    const found = await publishedRollbackCandidates(info.lookupName, bundle.version);
    if (!found.ok) {
      return { ok: false, status: 'failed', error: `读取旧版本列表失败：${found.error}` };
    }
    return {
      ok: true,
      status: 'listed',
      name,
      current: bundle.version,
      kind: info.kind,
      versions: found.versions,
      total: found.total,
    };
}

export async function rollbackAction(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi, selfUpdateable } = ac;
  const A = env.activation;
    const blocked = requireApi('installBundle', 'removeBundle');
    if (blocked) return blocked;
    const current = String(bundle.version ?? '');
    const info = rollbackSourceInfo(bundle);
    if (!info) {
      return {
        ok: false,
        status: 'failed',
        error: '这个插件不是从 npm registry 安装的；本地、Git 和发布包安装不支持自动回滚到旧版本',
      };
    }
    const entries = readUpdateHistory();
    const record = entries.find(
      (entry) => entry.name === name && entry.to === current && entry.rollbackable && !entry.rolledBackAt,
    );
    if (record && record.kind !== info.kind) {
      return {
        ok: false,
        status: 'failed',
        error: '这个插件的安装来源已经变化，不能沿用旧的更新记录回滚',
      };
    }
    // Older clients sent no version and could only install the recorded
    // previous release. Keep that request valid while the picker may choose
    // any earlier published version. Never trust the client's claim: check
    // the target again against the live registry and the current host verdict.
    let target = typeof options?.version === 'string' ? options.version.trim() : '';
    if (!target && record) target = record.from;
    if (!target) return { ok: false, status: 'failed', error: '请先选择一个要回滚到的旧版本' };
    const comparison = compareVersions(target, current);
    if (comparison === null) return { ok: false, status: 'failed', error: `无效的版本号：${target}` };
    if (comparison >= 0) return { ok: false, status: 'failed', error: `只能回滚到低于当前 ${current} 的版本` };
    const found = await publishedRollbackCandidates(info.lookupName, current);
    if (!found.ok) return { ok: false, status: 'failed', error: `读取旧版本列表失败：${found.error}` };
    const option = found.versions.find((item) => item.version === target);
    if (!option) return { ok: false, status: 'failed', error: `registry 中没有找到早于 ${current} 的版本 ${target}` };
    if (!option.compatible) {
      return {
        ok: false,
        status: 'failed',
        error: option.reason === 'not-bundle'
          ? `${target} 不是可安装的 DSH 插件版本，不能回滚`
          : `${target} 与当前 DSH 版本不兼容，不能回滚到这个版本`,
      };
    }
    // `updateBundle` refuses anything older than the installed version. Move
    // the exact release through a guarded remove/reinstall instead, using the
    // alias form when the local name differs from the published package name.
    const spec = info.kind === 'alias' ? aliasInstallSpec(bundle, target) : `${info.lookupName}@${target}`;
    if (!spec) return { ok: false, status: 'failed', error: '别名安装信息不完整，不能自动回滚' };
    let checkpoint;
    try {
      checkpoint = await makeCheckpoint(bundle, target, 'rollback', false);
    } catch (error) {
      return {
        ok: false,
        status: 'failed',
        error: `无法创建升级前恢复点，已取消回滚：${messageOf(error)}`,
      };
    }
    let result;
    try {
      result = { result: (await reinstallBundleVersion(manager, name, bundle, spec)).result };
    } catch (error) {
      const recovery = await restorePoint(manager, name, checkpoint, bundle);
      const row = report.plugins.find((item) => item.name === name);
      if (row) row.restorePoints = await restorePointsFor(name);
      return {
        ok: false,
        status: recovery.ok ? 'failed-restored' : 'recovery-needed',
        error: `${messageOf(error)}${recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`}`,
      };
    }
    const verdict = normalizeHostResult(result);
    // `updateBundle` refuses older versions, so a rollback is a remove +
    // install. Accept it only when the Host acknowledges a real application
    // OR the installed manifest already proves the target version is on disk.
    const installedNow = await installedVersionOnDisk(profileRoot(), name).catch(() => null);
    const reachedTarget = Boolean(installedNow) && compareVersions(installedNow, target) === 0;
    if (!reachedTarget) {
      const recovery = await restorePoint(manager, name, checkpoint, bundle);
      const row = report.plugins.find((item) => item.name === name);
      if (row) row.restorePoints = await restorePointsFor(name);
      return {
        ok: false,
        status: recovery.ok ? 'failed-restored' : 'recovery-needed',
        error: `${failureText(result, 'rollback failed')}${
          recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`
        }`,
      };
    }
    const application = verdict.application ?? null;
    const now = Date.now();
    // Consume the original update record when it existed. Arbitrary older
    // versions do not need a prior panel update: their audit entry is enough.
    if (record) record.rolledBackAt = now;
    entries.unshift({
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      from: current,
      to: target,
      at: now,
      kind: 'rollback',
      application,
      rollbackable: false,
      rolledBackAt: null,
      checkpointId: checkpoint.id,
    });
    const historySaved = writeUpdateHistory(entries);
    // Pin the version we just backed away from. Otherwise an auto-update
    // cycle would immediately reinstall the newest one before the user could
    // inspect the chosen older version. “恢复此版本” releases this hold.
    const heldKey = `${name}@${current}`;
    report.settings = writeSettings({
      ignoredVersions: [...new Set([...(readSettings().ignoredVersions ?? []), heldKey])],
    });
    const row = report.plugins.find((item) => item.name === name);
    if (row) {
      moveRowBucket(row.status, 'skipped');
      row.from = target;
      row.to = current;
      row.status = 'skipped';
      row.note = 'version-ignored';
      row.ignoredVersion = current;
      row.rollback = null;
      row.restorePoints = await restorePointsFor(name);
      report.installSeq = (report.installSeq ?? 0) + 1;
    }
    return {
      ok: true,
      status: 'rolled-back',
      from: current,
      to: target,
      application,
      historySaved,
    };
}

export async function checkpointAction(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi, selfUpdateable } = ac;
  const A = env.activation;
    try {
      const row = report.plugins.find((item) => item.name === name);
      const releaseSource =
        String(row?.source ?? '').startsWith('github:') ||
        /^file:.*\.(?:tgz|tar\.gz)(?:$|[?#])/i.test(String(bundle.source ?? ''));
      const checkpoint = await makeCheckpoint(bundle, bundle.version, 'safety', releaseSource);
      if (row) row.restorePoints = await restorePointsFor(name);
      return { ok: true, status: 'checkpointed', checkpoint: checkpointSummary(checkpoint) };
    } catch (error) {
      return { ok: false, status: 'failed', error: `无法保存恢复点：${messageOf(error)}` };
    }
}

export async function deleteRestoreAction(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi, selfUpdateable } = ac;
  const A = env.activation;
    try {
      const checkpoint = await getCheckpoint(profileRoot(), String(options?.id ?? ''));
      if (checkpoint.name !== name) return { ok: false, status: 'failed', error: '恢复点不属于这个插件' };
      await deleteCheckpoint(profileRoot(), checkpoint.id, { force: options?.force === true });
      const row = report.plugins.find((item) => item.name === name);
      if (row) row.restorePoints = await restorePointsFor(name);
      return { ok: true, status: 'restore-deleted', id: checkpoint.id };
    } catch (error) {
      return { ok: false, status: 'failed', error: `无法删除恢复点：${messageOf(error)}` };
    }
}

export async function restorePointAction(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi, selfUpdateable } = ac;
  const A = env.activation;
    let checkpoint;
    try {
      checkpoint = await getCheckpoint(profileRoot(), String(options?.id ?? ''));
    } catch (error) {
      return { ok: false, status: 'failed', error: messageOf(error) };
    }
    if (checkpoint.name !== name) return { ok: false, status: 'failed', error: '恢复点不属于这个插件' };
    const row = report.plugins.find((item) => item.name === name);
    const installed = await installedVersionOnDisk(profileRoot(), name);
    const current = installed || String(bundle.version ?? '');
    const alreadyExact =
      current === checkpoint.from &&
      checkpoint.status !== 'needs-recovery' &&
      (await installedMatchesCheckpoint(profileRoot(), name, checkpoint.id).catch(() => false)) &&
      (await declarationsSatisfiedByCheckpoint(profileRoot(), checkpoint.id).catch(() => false));
    if (alreadyExact) {
      try {
        await verifyCheckpoint(profileRoot(), checkpoint.id);
        let statusWarning = null;
        if (checkpoint.status !== 'restored') {
          try {
            await setCheckpointStatus(profileRoot(), checkpoint.id, 'restored', { restoredAt: Date.now() });
          } catch (error) {
            statusWarning = `当前安装已与恢复点一致，但恢复点状态写回失败：${messageOf(error)}`;
          }
        }
        if (row) row.restorePoints = await restorePointsFor(name);
        return {
          ok: true,
          status: 'restore-current',
          from: current,
          to: current,
          mode: 'already-present',
          unchanged: true,
          ...(statusWarning ? { warning: statusWarning } : {}),
        };
      } catch (error) {
        return { ok: false, status: 'failed', error: messageOf(error) };
      }
    }
    let safety = null;
    let safetyWarning = null;
    try {
      safety = await makeCheckpoint(
        { ...bundle, version: current },
        checkpoint.from,
        'safety',
        checkpoint.kind === 'release',
        [checkpoint.id],
      );
    } catch (error) {
      // A missing/broken installation can still be recovered from its backup;
      // otherwise refuse to overwrite a readable installation without a way back.
      if (installed) {
        return { ok: false, status: 'failed', error: `无法为当前安装创建保护恢复点，已取消还原：${messageOf(error)}` };
      }
      safetyWarning = `当前安装无法创建保护恢复点，仍继续从已校验的恢复点还原：${messageOf(error)}`;
    }
    const restored = await restorePoint(manager, name, checkpoint, bundle, { force: options?.force === true });
    if (row) row.restorePoints = await restorePointsFor(name);
    if (!restored.ok) {
      return {
        ok: false,
        status: 'recovery-needed',
        error: restored.error || '恢复失败',
        id: checkpoint.id,
        ...(safetyWarning ? { warning: safetyWarning } : {}),
      };
    }
    const now = Date.now();
    const entries = readUpdateHistory();
    entries.unshift({
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      name,
      from: current,
      to: restored.version,
      at: now,
      kind: 'restore',
      application: restored.application ?? null,
      rollbackable: false,
      rolledBackAt: null,
      checkpointId: safety?.id ?? null,
    });
    const historySaved = writeUpdateHistory(entries);
    if (compareVersions(restored.version, current) < 0) {
      report.settings = writeSettings({
        ignoredVersions: [...new Set([...(readSettings().ignoredVersions ?? []), `${name}@${current}`])],
      });
    }
    if (row) {
      moveRowBucket(row.status, 'updated');
      row.from = restored.version;
      row.to = restored.version;
      row.status = 'updated';
      row.note = restored.restartRequired ? 'restart-required' : 'restored-point';
      row.rollback = null;
      delete row.ignoredVersion;
      report.installSeq = (report.installSeq ?? 0) + 1;
    }
    return {
      ok: true,
      status: 'restored-point',
      from: current,
      to: restored.version,
      mode: restored.mode,
      restartRequired: Boolean(restored.restartRequired),
      application: restored.application ?? null,
      safetyId: safety?.id ?? null,
      historySaved,
      ...(safetyWarning ? { warning: safetyWarning } : {}),
      ...(restored.warning ? { restoreWarning: restored.warning } : {}),
    };
}
