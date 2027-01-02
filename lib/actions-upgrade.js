import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installedVersionOnDisk } from './checkpoints.js';
import { SELF_NAME } from './constants.js';
import { readUpdateHistory, rollbackFor } from './history.js';
import { reinstallBundleVersion } from './install.js';
import { aliasTarget, versionFromTag } from './manifests.js';
import { profileRoot, releaseDownloadDir } from './paths.js';
import {
  fetchGithubReleaseAsset,
  installGithubRelease,
  latestGithubRelease,
  MAX_RELEASE_BYTES,
  npmLatestVersion,
  pickReleaseAsset,
  safePathPart,
} from './release.js';
import { report, pushError } from './report.js';
import { checkpointForUpdate, restorePointsFor, restorePoint } from './restore.js';
import { applyUpdateResult, failureText, normalizeHostResult, settleExternal } from './results.js';
import { writeSelfUpdateState } from './self-update.js';
import { compareVersions, parseVersion } from './semver.js';
import { npmArchiveSource, replacementInstallSpec } from './specs.js';
import {
  installIncompleteText,
  installedPackageComplete,
  reconcileText,
} from './update-reconcile.js';
import { describeError, messageOf } from './util.js';
import { listVersionsBounded, pickRegistryVersion } from './versions.js';

/**
 * Roll a failed update back through its checkpoint and describe the outcome.
 * `result` is the raw manager result (or a stand-in carrying the thrown text).
 */
async function recoverFailedUpdate(manager, name, target, bundle, checkpoint, tracked, result, verb) {
  let suffix = '';
  let recovered = false;
  let recovery = null;
  if (checkpoint) {
    try {
      recovery = await restorePoint(manager, name, checkpoint, bundle);
    } catch (error) {
      // A thrown restore is a failed recovery too; the update failure must
      // still be reported together with the recovery outcome.
      recovery = { ok: false, error: messageOf(error) };
    }
    recovered = Boolean(recovery && recovery.ok);
    suffix = recovery.ok
      ? `；已恢复 ${name}@${checkpoint.from}`
      : `；自动恢复失败：${recovery.error || '未知错误'}`;
  }
  if (tracked) {
    tracked.to = target;
    tracked.restorePoints = await restorePointsFor(name);
    tracked.status = 'failed';
    tracked.note = checkpoint ? (recovered ? 'update-failed-restored' : 'recovery-needed') : 'update-failed';
    if (checkpoint && !recovered) {
      pushError('recovery', `${name}@${checkpoint.from}`, recovery?.error || '恢复失败');
    }
  }
  return {
    ok: false,
    status: recovered ? 'failed-restored' : checkpoint ? 'recovery-needed' : 'failed',
    error: `${failureText(result, verb)}${suffix}`,
  };
}

export async function upgradeAction(env, name, options, ac) {
  // `bundle` is reassigned whenever the checkpoint discovers a different
  // installed baseline (or an external update raced us), so it must be `let`.
  const { manager, actionCapabilities, requireApi, selfUpdateable } = ac;
  let { bundle } = ac;
  const A = env.activation;
  const tracked = (report.plugins ?? []).find((item) => item.name === name) ?? null;
  // A previous attempt already established that the on-disk target is
  // incomplete. The next "upgrade" click is therefore a real reinstall of
  // that exact version, not an "already current" early return.
  const repairTarget =
    tracked && tracked.note === 'install-incomplete' && typeof tracked.to === 'string' && parseVersion(tracked.to)
      ? tracked.to
      : null;

  // A target directory that is present but unusable must be reported as an
  // explicit failure, never as current/latest and never rolled back.
  const failIncomplete = (version, reason) => {
    const text = installIncompleteText(name, version, reason);
    if (tracked) {
      tracked.status = 'failed';
      tracked.note = 'install-incomplete';
      tracked.to = version;
    }
    pushError('update', name, text);
    return { ok: false, status: 'failed', error: text };
  };

  // Apply one non-self result strictly (the Host enum + a real disk read) and
  // translate the outcome into the action verdict.
  const settle = async (result, target, checkpoint, release) => {
    const outcome = await applyUpdateResult(tracked, result, name, {
      bundle,
      release,
      checkpointId: checkpoint?.id ?? null,
      moveBucket: true,
    });
    if (tracked && checkpoint) tracked.restorePoints = await restorePointsFor(name);
    const application = normalizeHostResult(result).application ?? null;
    if (outcome === 'updated') {
      return { ok: true, status: 'updated', from: bundle.version, to: target, application };
    }
    if (outcome === 'current') {
      return { ok: true, status: 'current', version: tracked?.to ?? target };
    }
    if (outcome === 'failed' && tracked?.note === 'update-failed-preserved') {
      return {
        ok: false,
        status: 'failed',
        error: `${failureText(result, 'update failed')}；${reconcileText.preserved(tracked?.from ?? target)}`,
      };
    }
    if (outcome === 'failed' && tracked?.note === 'install-incomplete') {
      return { ok: false, status: 'failed', error: installIncompleteText(name, tracked?.to ?? target) };
    }
    if (outcome === 'skipped') {
      return {
        ok: false,
        status: 'overridden',
        error: `宿主报告 ${name} 的变更被覆盖（overridden），未实际应用`,
      };
    }
    if (outcome === 'incompatible') {
      return {
        ok: false,
        status: 'incompatible-host',
        error: `已跳过与当前宿主不兼容的版本 ${target}`,
      };
    }
    return recoverFailedUpdate(manager, name, target, bundle, checkpoint, tracked, result, 'update failed');
  };

  // A local archive install followed through a GitHub release: download the
  // published tarball and hand it to the plugin manager as a `file:` spec.
  if (tracked && typeof tracked.source === 'string' && tracked.source.startsWith('github:')) {
    const blocked = requireApi('installBundle');
    if (blocked) return blocked;
    const [owner, repo] = tracked.source.slice('github:'.length).split('/');
    // Resolve the release before the checkpoint: the snapshot must know the
    // version being replaced so an external install that already reached the
    // target is reconciled instead of being refused or rolled back.
    const latest = await latestGithubRelease(owner, repo);
    if (!latest.tag) return { ok: false, status: 'failed', error: latest.error || 'no GitHub release found' };
    const targetVersion = versionFromTag(latest.tag);
    if (!targetVersion) {
      return {
        ok: false,
        status: 'failed',
        error: `GitHub release 标签不是有效的版本号：${String(latest.tag).slice(0, 80)}`,
      };
    }
    let checkpoint = null;
    if (name !== SELF_NAME) {
      let prepared;
      try {
        prepared = await checkpointForUpdate(bundle, targetVersion, 'update', true);
      } catch (error) {
        return { ok: false, status: 'failed', error: `无法创建升级前恢复点，已取消更新：${messageOf(error)}` };
      }
      if (prepared.alreadyCurrent) {
        const complete = await installedPackageComplete(profileRoot(), name, prepared.version);
        if (!complete.ok && repairTarget && repairTarget === prepared.version) {
          // Force a real reinstall of the incomplete release from its archive.
          const repairBlocked = requireApi('installBundle', 'removeBundle');
          if (repairBlocked) return repairBlocked;
          const asset = pickReleaseAsset(latest.assets, latest.tag);
          if (!asset) {
            return {
              ok: false,
              status: 'failed',
              error: `release ${latest.tag} has no unique .tgz asset for version ${prepared.version}`,
            };
          }
          if (Number(asset.size) > MAX_RELEASE_BYTES) {
            return { ok: false, status: 'failed', error: `release asset is too large (${asset.size} bytes)` };
          }
          const file = join(
            releaseDownloadDir(),
            `dsh-updater-${safePathPart(name)}-${safePathPart(latest.tag)}.tgz`,
          );
          try {
            const { bytes } = await fetchGithubReleaseAsset(asset, owner, repo);
            writeFileSync(file, bytes);
          } catch (error) {
            return { ok: false, status: 'failed', error: `重新下载 ${latest.tag} 失败：${messageOf(error)}` };
          }
          let repairResult;
          try {
            repairResult = {
              result: (
                await reinstallBundleVersion(manager, name, { ...bundle, version: prepared.version }, `file:${file}`)
              ).result,
            };
          } catch (error) {
            repairResult = { result: { application: 'failed', error: describeError(error) } };
          }
          if (tracked) tracked.to = prepared.version;
          return settle(repairResult, prepared.version, null, true);
        }
        if (!complete.ok) return failIncomplete(prepared.version, complete.reason);
        await settleExternal(name, prepared.version);
        return { ok: true, status: 'current', version: prepared.version };
      }
      checkpoint = prepared.checkpoint;
      if (prepared.version !== bundle.version) {
        bundle = { ...bundle, version: prepared.version };
        if (tracked) {
          tracked.from = prepared.version;
          tracked.rollback = rollbackFor(readUpdateHistory(), name, prepared.version);
        }
      }
    }
    if (tracked) tracked.to = targetVersion;
    let released;
    try {
      released = await installGithubRelease(manager, name, owner, repo, latest);
    } catch (error) {
      const standIn = { result: { application: 'failed', error: describeError(error) } };
      return settle(standIn, targetVersion, checkpoint, true);
    }
    const { done } = released;
    return settle({ result: done }, targetVersion, checkpoint, true);
  }

  const alias = aliasTarget(bundle.source);
  const lookupName = alias && alias.name ? alias.name : name;
  const archive = npmArchiveSource(bundle);
  let picked;
  if (archive) {
    const latest = await npmLatestVersion(archive.name);
    if (latest.error) return { ok: false, status: 'failed', error: `npm registry 查询失败: ${latest.error}` };
    picked = { version: latest.version || null };
  } else {
    const blocked = requireApi('listVersions', 'updateBundle');
    if (blocked) return blocked;
    let list;
    try {
      list = await listVersionsBounded(manager, lookupName);
    } catch (error) {
      return {
        ok: false,
        status: 'registry-unavailable',
        error: `npm registry 查询失败，无法核实 ${lookupName} 的可用版本：${messageOf(error)}`,
      };
    }
    if (!list || list.status !== 'listed') {
      const reason = list?.problem || list?.reason || '未知原因';
      return {
        ok: false,
        status: 'registry-unavailable',
        error: `npm registry 未返回 ${lookupName} 的版本列表（${reason}），无法核实是否有更新；本次未执行更新`,
      };
    }
    picked = pickRegistryVersion(list);
    if (picked.ok === false) {
      const reason = picked.reason || picked.problem || '未知原因';
      return {
        ok: false,
        status: 'registry-unavailable',
        error: `npm registry 未能确定 ${lookupName} 的可用版本（${reason}），无法核实是否有更新；本次未执行更新`,
      };
    }
  }
  // Another updater (for example dsh-mobile-plugin updating itself) can
  // replace the package after this cycle listed it. Start from what the
  // manifest on disk says instead of the stale listBundles() snapshot.
  const onDisk = name === SELF_NAME
    ? null
    : await installedVersionOnDisk(profileRoot(), name).catch(() => null);
  const newerOnDisk = onDisk && compareVersions(onDisk, bundle.version) === 1 ? onDisk : null;
  const candidateNewer = Boolean(
    picked.version && compareVersions(picked.version, newerOnDisk ?? bundle.version) === 1,
  );
  if (!candidateNewer && repairTarget) {
    // The row says the installed target is incomplete: rewrite it for real.
    const repairBlocked = requireApi('installBundle', 'removeBundle');
    if (repairBlocked) return repairBlocked;
    if (tracked) tracked.to = repairTarget;
    const repairBundle = { ...bundle, version: repairTarget };
    const spec = replacementInstallSpec(repairBundle, repairTarget) ?? `${name}@${repairTarget}`;
    let repairResult;
    try {
      repairResult = { result: (await reinstallBundleVersion(manager, name, repairBundle, spec)).result };
    } catch (error) {
      repairResult = { result: { application: 'failed', error: describeError(error) } };
    }
    return settle(repairResult, repairTarget, null, false);
  }
  if (!candidateNewer) {
    if (newerOnDisk) {
      const complete = await installedPackageComplete(profileRoot(), name, newerOnDisk);
      if (!complete.ok) return failIncomplete(newerOnDisk, complete.reason);
      await settleExternal(name, newerOnDisk);
      return { ok: true, status: 'current', version: newerOnDisk };
    }
    if (onDisk) {
      const complete = await installedPackageComplete(profileRoot(), name, onDisk);
      if (!complete.ok) return failIncomplete(onDisk, complete.reason);
    }
    // A candidate that does not parse can never be "newer"; report the
    // current install as it is.
    return { ok: true, status: 'current', version: bundle.version };
  }
  if (newerOnDisk) {
    bundle = { ...bundle, version: newerOnDisk };
    if (tracked) {
      tracked.from = newerOnDisk;
      tracked.rollback = rollbackFor(readUpdateHistory(), name, newerOnDisk);
    }
  }
  const replacement = replacementInstallSpec(bundle, picked.version);
  if (replacement) {
    const replacementBlocked = requireApi('installBundle', 'removeBundle');
    if (replacementBlocked) return replacementBlocked;
  }
  if (tracked) tracked.to = picked.version;

  let result;
  if (name === SELF_NAME) {
    const attempt = writeSelfUpdateState({
      from: bundle.version,
      to: picked.version,
      at: Date.now(),
      phase: 'pending',
    });
    report.selfUpdate = { ...attempt, consumed: false };
    try {
      result = await manager.updateBundle(name, picked.version);
    } catch (error) {
      const why = messageOf(error);
      const failed = writeSelfUpdateState({
        from: bundle.version,
        to: picked.version,
        at: Date.now(),
        phase: 'failed',
        error: why,
      });
      report.selfUpdate = { ...failed, consumed: false };
      return { ok: false, status: 'failed', error: why };
    }
    const verdict = normalizeHostResult(result);
    // The updater replaces the running UI; the Host acknowledges with
    // applied/restart-required. Anything else is a failure.
    const succeeded =
      verdict.known && !verdict.failed && (verdict.application === 'applied' || verdict.application === 'restart-required');
    const outcome = await settle(result, picked.version, null, false);
    const accepted = succeeded && outcome.ok;
    const state = writeSelfUpdateState({
      from: bundle.version,
      to: picked.version,
      at: Date.now(),
      phase: accepted ? 'succeeded' : 'failed',
      application: verdict.application,
      error: accepted ? null : verdict.diagnostic || verdict.message || verdict.code || '宿主未能激活新版本',
    });
    report.selfUpdate = { ...state, consumed: false };
    return accepted
      ? { ok: true, status: 'updated', from: bundle.version, to: picked.version, application: verdict.application }
      : { ok: false, status: 'failed', error: verdict.diagnostic || verdict.message || verdict.code || '宿主未能激活新版本' };
  }

  let checkpoint;
  try {
    const prepared = await checkpointForUpdate(bundle, picked.version, 'update', false);
    if (prepared.alreadyCurrent) {
      const complete = await installedPackageComplete(profileRoot(), name, prepared.version);
      if (!complete.ok) return failIncomplete(prepared.version, complete.reason);
      await settleExternal(name, prepared.version);
      return { ok: true, status: 'current', version: prepared.version };
    }
    checkpoint = prepared.checkpoint;
    if (prepared.version !== bundle.version) {
      bundle = { ...bundle, version: prepared.version };
      if (tracked) {
        tracked.from = prepared.version;
        tracked.rollback = rollbackFor(readUpdateHistory(), name, prepared.version);
      }
    }
  } catch (error) {
    return { ok: false, status: 'failed', error: `无法创建升级前恢复点，已取消更新：${messageOf(error)}` };
  }
  try {
    result = replacement
      ? { result: (await reinstallBundleVersion(manager, name, bundle, replacement)).result }
      : await manager.updateBundle(name, picked.version);
  } catch (error) {
    const standIn = {
      result: {
        application: 'failed',
        error: describeError(error),
      },
    };
    return settle(standIn, picked.version, checkpoint, false);
  }
  return settle(result, picked.version, checkpoint, false);
}
