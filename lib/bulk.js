import { SELF_NAME } from './constants.js';
import { describeError, messageOf } from './util.js';
import { profileRoot } from './paths.js';
import { report, pushError } from './report.js';
import { replacementInstallSpec } from './specs.js';
import { beginPackages, endPackages, packagesInUse } from './locks.js';
import { reinstallBundleVersion } from './install.js';
import { readUpdateHistory, rollbackFor } from './history.js';
import { latestGithubRelease, installGithubRelease } from './release.js';
import { checkpointForUpdate, restorePointsFor, restorePoint } from './restore.js';
import { applyUpdateResult, failureText, settleExternal } from './results.js';
import { probeCapabilities, versionFromTag } from './manifests.js';
import { parseVersion } from './semver.js';
import {
  installIncompleteText,
  installedPackageComplete,
  isAmbiguousUpdateFailure,
  reconcileFailedPackage,
  reconcileText,
} from './update-reconcile.js';

/** Names of manager methods the batch cannot proceed without. */
function missingMethods(methods, names) {
  return names.filter((name) => !methods[name]);
}

export async function runUpgradeAll(env) {
  const { ctx } = env;
  const A = env.activation;
  const manager = ctx.get('pluginManager');
  if (
    A.inFlight ||
    A.actionInFlight ||
    A.sourceReadInProgress ||
    (report.upgradeAll && report.upgradeAll.running) ||
    (report.sync && report.sync.running) ||
    (report.accountSync && report.accountSync.running) ||
    packagesInUse()
  ) {
    return false;
  }
  if (!manager) {
    report.upgradeAll = { running: false, items: [], error: '插件管理服务不可用' };
    return false;
  }
  // Freeze eligibility at the start of the batch: a later row mutation must
  // never add or remove a package from this run, and the user's cancel
  // applies to this exact snapshot.
  const targets = (report.plugins ?? [])
    .filter(
      (row) =>
        row.name !== SELF_NAME &&
        row.to &&
        row.to !== row.from &&
        row.note !== 'version-ignored' &&
        row.note !== 'incompatible-host',
    )
    .map((row) => ({ row, name: row.name, from: row.from, to: row.to, source: row.source, spec: row.spec }));
  const lease = beginPackages('upgrade-all');
  if (!lease) return false;
  A.batchCancelRequested = false;
  report.upgradeAll = {
    running: true,
    startedAt: Date.now(),
    finishedAt: null,
    total: targets.length,
    items: [],
    error: null,
    current: null,
    cancelRequested: false,
    cancelled: false,
  };
  try {
    const methods = probeCapabilities(ctx).pluginManager.methods ?? {};
    let bundles = [];
    try {
      bundles = await manager.listBundles();
    } catch {
      bundles = [];
    }
    for (const snapshot of targets) {
      if (A.batchCancelRequested) break;
      const row = snapshot.row;
      report.upgradeAll.current = snapshot.name;
      let checkpoint = null;
      let bundle = null;
      let pushed = false;
      const item = {
        name: snapshot.name,
        from: snapshot.from,
        to: snapshot.to,
        status: 'failed',
        reason: null,
      };
      const finish = (patch = {}) => {
        Object.assign(item, patch);
        if (!pushed) {
          pushed = true;
          report.upgradeAll.items.push(item);
        }
      };
      const fail = (reason, note = null, error = null) => {
        row.status = 'failed';
        if (note) row.note = note;
        item.reason = reason;
        if (error) pushError('update', snapshot.name, error);
        finish();
      };
      const recover = async () => {
        if (!checkpoint) return;
        item.checkpointId = checkpoint.id;
        try {
          const recovery = await restorePoint(manager, snapshot.name, checkpoint, bundle);
          item.restored = recovery.ok === true;
          item.restoreMode = recovery.mode ?? null;
          item.restartRequired = recovery.restartRequired === true;
          row.restorePoints = await restorePointsFor(snapshot.name).catch(() => row.restorePoints ?? []);
          row.status = 'failed';
          row.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
          if (!recovery.ok) {
            pushError('recovery', `${snapshot.name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
        } catch (recoveryError) {
          item.restored = false;
          row.status = 'failed';
          row.note = 'recovery-needed';
          pushError('recovery', `${snapshot.name}@${checkpoint.from}`, recoveryError);
        }
      };
      try {
        const found = bundles.find((candidate) => candidate.name === snapshot.name);
        if (!found) {
          fail('bundle-missing', 'bundle-missing');
          continue;
        }
        bundle = found;
        const release = String(snapshot.source ?? '').startsWith('github:');
        let releaseLatest = null;
        let owner = null;
        let repo = null;
        let target = versionFromTag(snapshot.to);
        let result;
        if (!target || !parseVersion(target)) {
          fail('invalid-version', 'invalid-version');
          continue;
        }
        if (release) {
          const absent = missingMethods(methods, ['installBundle']);
          if (absent.length > 0) {
            fail(`当前 DSH 未提供 ${absent.map((m) => `pluginManager.${m}`).join('、')}，无法更新 ${snapshot.name}`, 'api-unavailable');
            continue;
          }
          // Read the release before the snapshot for the same reason as a
          // single upgrade: the checkpoint must cover the version actually
          // being installed, not a stale row value.
          [owner, repo] = String(snapshot.source).slice('github:'.length).split('/');
          releaseLatest = await latestGithubRelease(owner, repo);
          if (!releaseLatest.tag) {
            fail(releaseLatest.error || 'no GitHub release found');
            continue;
          }
          target = versionFromTag(releaseLatest.tag);
          if (!target || !parseVersion(target)) {
            fail(`GitHub release 标签不是有效的版本号：${String(releaseLatest.tag).slice(0, 80)}`);
            continue;
          }
        }
        item.to = target;
        let prepared;
        try {
          prepared = await checkpointForUpdate(bundle, target, 'update', release);
        } catch (error) {
          fail(`无法创建恢复点：${messageOf(error)}`, 'checkpoint-failed', error);
          continue;
        }
        if (prepared.alreadyCurrent) {
          // The stale listBundles() snapshot lost the race with another
          // updater. The target is already on disk; do not install again and
          // never keep a checkpoint that could roll it back. But a directory
          // that exists without a usable install is a failure, not current.
          const complete = await installedPackageComplete(profileRoot(), snapshot.name, prepared.version);
          if (!complete.ok) {
            row.to = prepared.version;
            item.to = prepared.version;
            const reason = installIncompleteText(snapshot.name, prepared.version, complete.reason);
            fail(reason, 'install-incomplete', reason);
            continue;
          }
          await settleExternal(snapshot.name, prepared.version);
          finish({ to: prepared.version, status: 'current', reason: 'already-current' });
          continue;
        }
        checkpoint = prepared.checkpoint;
        if (prepared.version !== bundle.version) {
          bundle = { ...bundle, version: prepared.version };
          row.from = prepared.version;
          row.rollback = rollbackFor(readUpdateHistory(), snapshot.name, prepared.version);
        }
        if (release) {
          // Same release path as a single upgrade: local bundles use the
          // published tarball, never the registry.
          const released = await installGithubRelease(manager, snapshot.name, owner, repo, releaseLatest);
          result = released.done ? { result: released.done } : null;
        } else {
          const replacement = replacementInstallSpec(bundle, target);
          if (replacement) {
            const absent = missingMethods(methods, ['installBundle', 'removeBundle']);
            if (absent.length > 0) {
              fail(`当前 DSH 未提供 ${absent.map((m) => `pluginManager.${m}`).join('、')}，无法更新 ${snapshot.name}`, 'api-unavailable');
              continue;
            }
            const outcome = await reinstallBundleVersion(manager, snapshot.name, bundle, replacement);
            result = { result: outcome.result };
          } else {
            if (missingMethods(methods, ['updateBundle']).length > 0) {
              fail(`当前 DSH 未提供 pluginManager.updateBundle，无法更新 ${snapshot.name}`, 'api-unavailable');
              continue;
            }
            result = await manager.updateBundle(snapshot.name, target);
          }
        }
        row.to = target;
        const outcome = await applyUpdateResult(row, result, snapshot.name, {
          bundle,
          release,
          checkpointId: checkpoint?.id ?? null,
          moveBucket: true,
        });
        if (outcome === 'updated') {
          item.checkpointId = checkpoint?.id ?? null;
          row.restorePoints = await restorePointsFor(snapshot.name).catch(() => row.restorePoints ?? []);
          finish({ to: row.to ?? target, status: 'updated', reason: null });
          continue;
        }
        if (outcome === 'current') {
          finish({ to: row.to ?? target, status: 'current', reason: 'already-current' });
          continue;
        }
        if (outcome === 'failed' && row.note === 'update-failed-preserved') {
          finish({ to: row.to ?? target, status: 'failed', reason: failureText(result, 'update failed') });
          continue;
        }
        if (outcome === 'failed' && row.note === 'install-incomplete') {
          finish({
            to: row.to ?? target,
            status: 'failed',
            reason: installIncompleteText(snapshot.name, row.to ?? target),
          });
          continue;
        }
        if (outcome === 'incompatible') {
          finish({ to: row.to ?? target, status: 'skipped', reason: 'incompatible-host' });
          continue;
        }
        if (outcome === 'skipped') {
          finish({ to: row.to ?? target, status: 'skipped', reason: 'overridden' });
          continue;
        }
        fail(failureText(result, 'update failed'));
        await recover();
      } catch (error) {
        const described = describeError(error);
        const text = described.text || messageOf(error);
        const wanted = versionFromTag(item.to);
        const reconciled = await reconcileFailedPackage(snapshot.name, wanted, error, {
          ambiguous: isAmbiguousUpdateFailure(error),
        });
        if (reconciled.action === 'external') {
          await settleExternal(snapshot.name, reconciled.version);
          finish({ to: reconciled.version, status: 'current', reason: 'already-current' });
          continue;
        }
        if (reconciled.action === 'preserve') {
          row.from = reconciled.version;
          row.to = reconciled.version;
          row.restorePoints = await restorePointsFor(snapshot.name).catch(() => row.restorePoints ?? []);
          fail(text, 'update-failed-preserved', `${text}；${reconcileText.preserved(reconciled.version)}`);
          continue;
        }
        if (reconciled.action === 'incomplete') {
          row.to = reconciled.version;
          row.restorePoints = await restorePointsFor(snapshot.name).catch(() => row.restorePoints ?? []);
          const detail = `${text}；${installIncompleteText(snapshot.name, reconciled.version, reconciled.incomplete)}`;
          fail(detail, 'install-incomplete', detail);
          continue;
        }
        fail(text, 'update-threw', error);
        await recover();
      }
    }
  } finally {
    report.upgradeAll.running = false;
    report.upgradeAll.current = null;
    report.upgradeAll.cancelRequested = A.batchCancelRequested;
    report.upgradeAll.cancelled = A.batchCancelRequested && report.upgradeAll.items.length < targets.length;
    report.upgradeAll.finishedAt = Date.now();
    A.batchCancelRequested = false;
    endPackages(lease);
    A.drainPendingWork();
  }
}
