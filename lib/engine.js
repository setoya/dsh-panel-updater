import { join } from 'node:path';
import { checkpointSummary, deleteCheckpoint, installedVersionOnDisk, listCheckpoints, safeSpec } from './checkpoints.js';
import { SELF_NAME } from './constants.js';
import { describeError, messageOf } from './util.js';
import { compareVersions, parseVersion } from './semver.js';
import { profileRoot } from './paths.js';
import { readSettings, readSettingsDetailed } from './settings.js';
import { report, resetReport, pushError } from './report.js';
import { manifestCache, blockedVersions, readManifest, aliasTarget, buildLinks, installedMoment, harnessVersion, probeCapabilities, githubRepoOf, isArchiveSpec, versionFromTag } from './manifests.js';
import { resolveRemoteSpec, platformMeta, npmArchiveSource, replacementInstallSpec } from './specs.js';
import { beginPackages, endPackages } from './locks.js';
import { reinstallBundleVersion } from './install.js';
import { readUpdateHistory, rollbackFor } from './history.js';
import { latestGithubRelease, npmLatestVersion, installGithubRelease } from './release.js';
import { checkpointForUpdate, restorePointsFor, restorePoint } from './restore.js';
import { writeSelfUpdateState, clearSelfUpdateState, consumeSelfUpdateState, lastSelfUpdateFailure } from './self-update.js';
import { checkDependencies, categorize, runtimeHealth } from './health.js';
import { readSources } from './market.js';
import { listVersionsBounded, pickRegistryVersion } from './versions.js';
import { applyUpdateResult, normalizeHostResult, settleExternal } from './results.js';
import { markIgnoredChecks } from './ignore.js';
import {
  installIncompleteText,
  installedPackageComplete,
  isAmbiguousUpdateFailure,
  reconcileFailedPackage,
  reconcileText,
} from './update-reconcile.js';

/**
 * A bundle directory that exists on disk but is not a complete install must
 * never be reported as current/latest. Prefer the manifest on disk over the
 * possibly stale row snapshot when naming the broken version.
 */
async function markIncompleteInstalled(row, bundle) {
  if (bundle.name === SELF_NAME) return false;
  // Only replace a would-be "current" verdict. Rows already carrying a
  // capability/source explanation (api-unavailable, not-updatable, …) or a
  // skipped state must keep that more specific reason.
  if (row.status === 'skipped' || row.note) return false;
  const disk = await installedVersionOnDisk(profileRoot(), bundle.name).catch(() => null);
  const version = disk || row.from || bundle.version;
  if (!version) return false;
  const complete = await installedPackageComplete(profileRoot(), bundle.name, version);
  if (complete.ok) return false;
  row.status = 'failed';
  row.note = 'install-incomplete';
  row.to = version;
  pushError('update', bundle.name, installIncompleteText(bundle.name, version, complete.reason));
  return true;
}

/**
 * Re-read and validate the auto-update permission immediately before a
 * mutation. A cycle spans network lookups and checkpoint I/O; the settings
 * snapshot taken at its start must not authorize an install after the user
 * turned auto-update off (or after the settings file became unreadable or
 * invalid, which puts the updater in conservative mode).
 */
function autoUpdatePermission(options) {
  if (options?.autoUpdate === false || options?.allowUpdate === false) {
    return { allowed: false, settings: null };
  }
  let state;
  try {
    state = readSettingsDetailed();
  } catch {
    return { allowed: false, settings: null };
  }
  const trustworthy =
    !state.conservative &&
    (state.source === 'primary' || (state.source === 'missing' && state.reason === 'first-install'));
  return {
    allowed: trustworthy && state.settings?.autoUpdate === true,
    settings: state.settings ?? null,
  };
}

/**
 * One check-and-update cycle.
 * @param trigger - what started it: `startup`, `interval`, `panel` or `manual`.
 */
export async function runOnce(ctx, trigger, options) {
  // Read-only phases (listing, version lookup) do not take the package lock:
  // the route uses `packagesInUse()` to mean "a mutation is in flight". Each
  // install step takes its own lease below, and the activation's `inFlight`
  // guard keeps two cycles from overlapping in the first place.
  return runCycle(ctx, trigger, options ?? {});
}

async function runCycle(ctx, trigger, options) {
  const settings = readSettings();
  const previousSelfAttempt = consumeSelfUpdateState();
  // Once the "updated once" notice has been shown, a failed attempt is still
  // remembered as a fallback. It must never turn into a false "latest" when
  // the registry is unavailable, even though later cycles may retry normally.
  const lastSelfFailure = previousSelfAttempt ? null : lastSelfUpdateFailure();
  // Manifests change when a dependency is installed; a stale cache would keep
  // reporting a dependency that is now present.
  manifestCache.clear();
  resetReport(trigger);
  report.settings = settings;
  report.selfUpdate = previousSelfAttempt ? { ...previousSelfAttempt } : null;
  report.runtime.background = {
    inheritedTransaction: options.inherited === undefined ? null : options.inherited,
    canInstall: options.allowUpdate !== false,
  };
  try {
    report.runtime.hostVersion = harnessVersion(ctx);
    report.runtime.capabilities = probeCapabilities(ctx);
    const managerCapabilities = report.runtime.capabilities.pluginManager.methods;
    let manager;
    let market;
    try {
      manager = ctx.get('pluginManager');
      market = ctx.get('pluginMarket');
    } catch (error) {
      pushError('service', 'pluginManager', `无法访问宿主插件服务：${messageOf(error)}`, null, {
        hint: '更新器会在宿主恢复该服务后继续工作；可先升级 DSH 或重新打开 DSH。',
      });
      return;
    }
    report.runtime.manager = Boolean(manager);
    report.runtime.market = Boolean(market);
    report.runtime.profileDir = profileRoot();
    if (!manager) {
      pushError('service', 'pluginManager', 'plugin manager service is unavailable in this profile');
      return;
    }
    if (!managerCapabilities.listBundles) {
      pushError(
        'compatibility',
        'pluginManager.listBundles',
        `当前 DSH${report.runtime.hostVersion ? ` ${report.runtime.hostVersion}` : ''} 未提供插件列表接口 pluginManager.listBundles，更新器已停止写入操作`,
        null,
        {
          severity: 'error',
          hint: '请更新 dsh-panel-updater；如果它已经是最新版，请暂时使用 DSH 自带的插件页管理插件。',
        },
      );
      return;
    }
    if (!managerCapabilities.listPlugins) {
      pushError(
        'compatibility',
        'pluginManager.listPlugins',
        '当前 DSH 未提供扩展状态接口，仍可检查插件版本，但无法判断扩展是否已加载',
        null,
        { severity: 'warning', hint: '只影响健康状态显示，不影响版本列表和恢复点。' },
      );
    }
    const missingMutators = ['listVersions', 'updateBundle', 'installBundle', 'removeBundle', 'setBundleEnabled', 'setPluginEnabled']
      .filter((method) => method !== 'listVersions' && !managerCapabilities[method]);
    if (missingMutators.length > 0) {
      pushError(
        'compatibility',
        'pluginManager.actions',
        `当前 DSH 精简了部分插件管理接口，受影响的操作已自动停用：${missingMutators.join('、')}`,
        null,
        {
          severity: 'warning',
          hint: '版本查看与仍受支持的只读操作不受影响；升级 dsh-panel-updater 后会自动使用新接口。',
        },
      );
    }

    let bundles = [];
    try {
      bundles = await manager.listBundles();
    } catch (error) {
      pushError('list-bundles', null, error);
      return;
    }

    const marketEntries = market ? (await readSources(market)).entries : new Map();

    // Live Loader entries, so every row can report whether its extensions loaded.
    let entries = new Map();
    try {
      const live = managerCapabilities.listPlugins ? await manager.listPlugins() : [];
      entries = new Map(live.map((item) => [String(item.entryId), item]));
    } catch {
      entries = new Map();
    }

    /**
     * Host-shipped bundles are not the profile owner's to manage: they arrive
     * with the DSH installation, cannot be upgraded from a registry, and must
     * never be offered an uninstall button. A newer DSH may add one (0.3.0 did,
     * `@deepseek-ai/dsh-desktop-host`), so this is a pattern, not a fixed list.
     */
    const isHostShipped = (item) =>
      String(item.name ?? '').startsWith('@deepseek-ai/') ||
      ['dsh-base', 'dsh-web-app', 'dsh-headless', 'dsh-sdk-app', 'dsh-acp-app', 'dsh-sdk-minimal'].includes(
        String(item.name ?? ''),
      );
    const targets = bundles.filter(
      (item) =>
        item.availability === 'profile' &&
        item.version &&
        item.name &&
        !isHostShipped(item),
    );

    const historyEntries = readUpdateHistory();
    const checkpointEntries = await listCheckpoints(profileRoot());
    for (let bundle of targets) {
      const listed = marketEntries.get(bundle.name);
      const manifest = readManifest(bundle.name);
      const deps = checkDependencies(bundle.name, manifest);
      // Only a dependency the market lists is installable: plain libraries cannot
      // be added as bundles, so offering that button would be a lie.
      deps.installable = deps.missing.filter((dep) => marketEntries.has(dep));
      const isSelf = bundle.name === SELF_NAME;
      // `listBundles` gives a registry copy a version/range spec; links, files
      // and Git checkouts are owned by their developer and are never replaced.
      const selfUpdateable = isSelf && categorize(bundle) === 'registry';
      const row = {
        name: bundle.name,
        from: bundle.version,
        to: null,
        status: 'current',
        note: null,
        source: null,
        links: buildLinks(bundle, listed),
        /** The exact install spec this profile used, reused when exporting. */
        spec: safeSpec(bundle.source ?? ''),
        /** What another device could install this from; null means manual only. */
        remote: resolveRemoteSpec(bundle, listed, readManifest(bundle.name)),
        /** Platform declaration, so another device can judge compatibility. */
        platform: platformMeta(readManifest(bundle.name)),
        /** Shown in the expanded row; never used for a decision. */
        description: (() => {
          const raw = manifest && manifest.description;
          if (typeof raw === 'string') return raw.slice(0, 600);
          if (raw && typeof raw === 'object') {
            for (const key of ['zh', 'en']) if (typeof raw[key] === 'string') return raw[key].slice(0, 600);
          }
          return '';
        })(),
        // Keep the updater's own group in the report even when it came from npm:
        // `selfUpdateable` is the trust decision, category is presentation.
        category: isSelf ? 'self' : categorize(bundle),
        /** Install time of the package directory, for the panel's sort menu. */
        installedAt: installedMoment(bundle.name),
        deps,
        runtime: runtimeHealth(bundle, entries),
        enabled: bundle.enabled !== false,
        /** Previous installed version, when this panel has a reversible update. */
        rollback: rollbackFor(historyEntries, bundle.name, bundle.version),
        /** Local, integrity-checked pre-upgrade safety points for this bundle. */
        restorePoints: checkpointEntries.filter((item) => item.name === bundle.name).map(checkpointSummary),
        /** Only an npm-installed updater may replace itself; local copies are frozen. */
        selfUpdateable,
      };
      report.plugins.push(row);
      report.counts.checked += 1;

      if (isSelf) row.note = selfUpdateable ? (settings.autoUpdate ? 'self-auto' : null) : 'self-local';

      let candidate = null;
      const rawSource = String(bundle.source ?? '');
      // A local install (`file:` / `link:`) has no registry entry to ask.
      const localInstall = !isSelf && /^(file|link):/i.test(rawSource);
      // GitHub releases may only replace a source that is itself replaceable:
      // a `github:` spec or a downloaded `file:*.tgz` archive. A linked or
      // directory install is the user's tree — never overwritten by a release.
      const localArchive = !isSelf && isArchiveSpec(rawSource);
      const githubSource = !isSelf && /^github:/i.test(rawSource);
      const localRepo = githubSource
        ? (() => {
            const match = /^github:([^/]+)\/([^/#?]+)/i.exec(rawSource);
            if (!match) return null;
            return { owner: match[1], repo: match[2].replace(/\.git$/i, '') };
          })()
        : localInstall
          ? githubRepoOf(readManifest(bundle.name))
          : null;
      const npmArchive = !isSelf ? npmArchiveSource(bundle) : null;
      const canInstallCandidate = (version) =>
        replacementInstallSpec(bundle, version)
          ? Boolean(managerCapabilities.installBundle && managerCapabilities.removeBundle)
          : Boolean(managerCapabilities.updateBundle);
      if (bundle.update === 'git') {
        row.note = 'git';
      } else if (localRepo) {
        if (!managerCapabilities.installBundle) {
          row.note = 'api-unavailable';
        } else {
        const latest = await latestGithubRelease(localRepo.owner, localRepo.repo);
        const releaseVersion = versionFromTag(latest.tag);
        if (latest.tag && releaseVersion) {
          candidate = releaseVersion;
          row.source = `github:${localRepo.owner}/${localRepo.repo}`;
          row.note = null;
        } else if (latest.tag) {
          // A tag that is not a strict version can never be settled or compared.
          row.note = 'not-updatable';
          pushError(
            'github-release',
            bundle.name,
            `GitHub release 标签不是有效的版本号：${String(latest.tag).slice(0, 80)}`,
            null,
            { severity: 'warning' },
          );
        } else {
          // 403/429 is GitHub's anonymous API quota: say so in the row without a
          // warning per cycle, and the fetch above already waits for the reset.
          row.note =
            latest.status === 403 || latest.status === 429 ? 'github-rate-limited' : 'not-updatable';
          if (latest.error) {
            pushError('github-release', bundle.name, `GitHub release 查询失败: ${latest.error}`, null, {
              severity: 'warning',
            });
          }
        }
        }
      } else if (localInstall && !localRepo) {
        // A local directory/link without repository metadata is private by
        // nature. Do not ask npm under its local alias and pretend its origin
        // is the registry: there is simply no remote source to pull.
        row.note = 'not-updatable';
      } else if (npmArchive) {
        // A registry tarball URL is still a named npm package. DSH's manager
        // refuses listVersions for direct archive specs, so compare its name
        // with npm ourselves; replacement uses an exact name@version install.
        if (!managerCapabilities.installBundle || !managerCapabilities.removeBundle) {
          row.note = 'api-unavailable';
        } else {
          try {
            const latest = await npmLatestVersion(npmArchive.name);
            if (latest.version) {
              candidate = latest.version;
              row.source = 'registry';
            } else if (latest.error) {
              pushError('registry', bundle.name, `npm registry 查询失败: ${latest.error}`, null, {
                severity: 'warning',
              });
            } else {
              row.note = 'not-updatable';
            }
          } catch (error) {
            pushError('registry', bundle.name, error);
            row.status = 'failed';
            row.note = 'registry-error';
            continue;
          }
        }
      } else if (!isSelf && !aliasTarget(bundle.source) && !managerCapabilities.listVersions) {
        // A newer Host may replace or remove listVersions. Keep the installed
        // inventory useful instead of turning the whole cycle into failures.
        row.note = 'api-unavailable';
      } else {
        try {
          // The plugin manager's `listVersions` only answers for versions installed
          // from the registry under their own name. The updater itself (a link
          // install) and npm-alias installs get their answer straight from npm.
          const alias = aliasTarget(bundle.source);
          const directName =
            isSelf ? bundle.name : alias && alias.name && alias.name !== bundle.name ? alias.name : null;
          if (directName) {
            const latest = await npmLatestVersion(directName);
            if (latest.version) {
              if (!canInstallCandidate(latest.version)) {
                row.note = 'api-unavailable';
              } else {
                candidate = latest.version;
                row.source = 'registry';
              }
            } else if (latest.error) {
              if (isSelf && !selfUpdateable) row.note = 'self-local';
              else {
                pushError('registry', bundle.name, `npm registry 查询失败: ${latest.error}`, null, {
                  severity: 'warning',
                });
              }
            } else {
              row.note = 'not-updatable';
            }
          } else {
            if (!managerCapabilities.listVersions) {
              row.note = 'api-unavailable';
            } else {
              const list = await listVersionsBounded(manager, bundle.name);
              const picked = pickRegistryVersion(list);
              if (picked.version) {
                candidate = picked.version;
                row.source = 'registry';
              } else if (list.status === 'refused' && list.problem === 'network') {
                pushError(
                  'registry',
                  bundle.name,
                  list.reason || 'registry lookup failed',
                  (list.attempts ?? [])
                    .map((attempt) => `${attempt.registry ?? 'pnpm default'}: ${attempt.problem ?? 'unknown'} ${attempt.reason ?? ''}`.trim())
                    .join('\n'),
                );
                row.status = 'failed';
                row.note = 'registry-network';
                continue;
              } else if (picked.problem) {
                row.note = picked.problem;
              }
            }
          }
        } catch (error) {
          if (isSelf && !selfUpdateable) {
            row.note = 'self-local';
          } else {
            pushError('registry', bundle.name, error);
            row.status = 'failed';
            row.note = 'registry-error';
            continue;
          }
        }
      }

      const listedVersion = listed?.version;
      const listedValid = typeof listedVersion === 'string' && parseVersion(listedVersion.trim()) !== null;
      const candidateValid = typeof candidate === 'string' && parseVersion(candidate) !== null;
      if (listedValid && (!candidateValid || compareVersions(listedVersion, candidate) === 1)) {
        if (!canInstallCandidate(listedVersion)) {
          candidate = null;
          row.note = 'api-unavailable';
        } else {
          candidate = listedVersion;
          row.source = `market:${listed.url}`;
        }
      }

      // An npm alias is published under another name and `listVersions` only
      // serves installed dependency names, so say why it cannot be checked
      // automatically instead of leaving a bare "no source to pull".
      const alias = aliasTarget(bundle.source);
      if (alias && alias.name !== bundle.name && (row.note === 'not-updatable' || row.note === 'not-found')) {
        row.note = 'alias-manual';
      }

      if (isSelf && !selfUpdateable) {
        // A linked/dev checkout may be ahead of npm or carry uncommitted work.
        // Never turn the Host's package manager loose on the developer's tree.
        row.to = row.from;
        row.status = 'current';
        row.note = 'self-local';
        report.counts.current += 1;
        continue;
      }

      if (isSelf && selfUpdateable && previousSelfAttempt?.to === row.from) {
        if (['succeeded', 'pending'].includes(previousSelfAttempt.phase)) {
          // The target version on disk is the proof that activation happened.
          // Pending means the process stopped before the outcome was written.
          // Consume the hand-off here even when an even newer release exists.
          row.to = row.from;
          row.status = 'updated';
          row.note = 'self-updated';
          report.counts.updated += 1;
          if (previousSelfAttempt.phase === 'pending') {
            writeSelfUpdateState({ ...previousSelfAttempt, phase: 'succeeded', consumed: true });
          }
          report.selfUpdate = { ...previousSelfAttempt, phase: 'succeeded' };
          continue;
        }
        // A consumed failure whose target is already the installed version
        // must not latch the row forever. Since the target is on disk now,
        // continue normal candidate resolution (newer releases, or a retry).
      }
      // A failed or interrupted attempt normally leaves the previous version in
      // place. Keep that failure visible even if the registry is offline, the
      // release was withdrawn, or an older release is now the only candidate.
      const unreadFailure =
        previousSelfAttempt && ['failed', 'pending'].includes(previousSelfAttempt.phase)
          ? previousSelfAttempt
          : null;
      const knownFailure = unreadFailure ?? lastSelfFailure;
      const interruptedSelf =
        isSelf &&
        selfUpdateable &&
        knownFailure &&
        compareVersions(knownFailure.to, row.from) === 1 &&
        (!candidate ||
          compareVersions(candidate, knownFailure.to) < 0 ||
          (unreadFailure && compareVersions(candidate, unreadFailure.to) !== 1));
      if (interruptedSelf) {
        const target = knownFailure.to;
        const pending = knownFailure.phase === 'pending';
        const why = pending
          ? '上次自身更新在完成前中断，当前仍是原版本'
          : knownFailure.error || '自身更新未成功，宿主已保留原版本';
        row.to = target;
        row.status = 'failed';
        row.note = 'self-update-failed';
        pushError(
          'self-update',
          SELF_NAME,
          pending ? `上次更新到 ${target} 未完成，当前仍是 ${row.from}` : `更新到 ${target} 未成功：${why}`,
          null,
          {
            hint: '当前版本仍在运行。可点「立即检查」或重试按钮再试一次；也可到 GitHub Releases 下载安装包手动更新。',
          },
        );
        continue;
      }

      if (!candidate) {
        if (await markIncompleteInstalled(row, bundle)) continue;
        row.to = row.from;
        if (row.status !== 'skipped') {
          row.status = 'current';
          report.counts.current += 1;
        }
        continue;
      }
      const candidateOrder = compareVersions(candidate, row.from);
      if (candidateOrder === null) {
        // Invalid versions are never silently "current": say the candidate is
        // unusable and leave the installed version untouched.
        row.to = row.from;
        row.status = 'skipped';
        row.note = 'invalid-version';
        report.counts.skipped += 1;
        pushError(
          'version',
          bundle.name,
          `候选版本 "${String(candidate).slice(0, 80)}" 不是有效的 SemVer 版本，已跳过`,
          null,
          { severity: 'warning' },
        );
        continue;
      }
      if (candidateOrder !== 1) {
        if (await markIncompleteInstalled(row, bundle)) continue;
        row.to = row.from;
        if (row.status !== 'skipped') {
          row.status = 'current';
          report.counts.current += 1;
        }
        continue;
      }

      row.to = candidate;
      // A failed self-install must be reported by the instance that takes over
      // after rollback, but should not be attempted a second time immediately.
      // A manual check or the next scheduled cycle retries the same release.
      if (
        isSelf &&
        selfUpdateable &&
        previousSelfAttempt &&
        ['failed', 'pending'].includes(previousSelfAttempt.phase) &&
        previousSelfAttempt.from === bundle.version &&
        previousSelfAttempt.to === candidate
      ) {
        const why =
          previousSelfAttempt.error ||
          (previousSelfAttempt.phase === 'pending'
            ? '上次自身更新在完成前中断，当前仍是原版本'
            : '自身更新未成功，宿主已保留原版本');
        row.status = 'failed';
        row.note = 'self-update-failed';
        pushError('self-update', SELF_NAME, `更新到 ${candidate} 未成功：${why}`, null, {
          hint: '当前版本仍在运行。可点「立即检查」或重试按钮再试一次；也可到 GitHub Releases 下载安装包手动更新。',
        });
        continue;
      }
      const ignoredKey = `${bundle.name}@${candidate}`;
      if (settings.ignoredVersions.includes(ignoredKey)) {
        // A skipped version stays visible and reversible: it is not an error,
        // and a later newer release is considered on its own merits.
        row.status = 'skipped';
        row.note = 'version-ignored';
        row.ignoredVersion = candidate;
        report.counts.skipped += 1;
        continue;
      }
      const blocked = blockedVersions.get(bundle.name);
      const blockedVersion = blocked && typeof blocked === 'object' ? blocked.version : blocked;
      // A refusal is only valid for the Host that produced it. Once the Host itself
      // has been upgraded (or the plugin ships a different candidate, handled by the
      // version check above), the old verdict no longer applies and we try again.
      const blockedHost = blocked && typeof blocked === 'object' ? blocked.hostVersion : null;
      const runningHost = harnessVersion(ctx);
      const hostMoved = Boolean(blockedHost && runningHost && blockedHost !== runningHost);
      if (hostMoved) blockedVersions.delete(bundle.name);
      if (blockedVersion === candidate && !hostMoved) {
        // Already refused by this Host once, so the installer is not asked again —
        // but the reason is still true and still reported, otherwise the panel
        // quietly claims there is nothing to fix.
        const requiresHost = blocked && typeof blocked === 'object' ? blocked.requiresHost : null;
        const hostVersion = blocked && typeof blocked === 'object' ? blocked.hostVersion : null;
        row.status = 'skipped';
        row.note = 'incompatible-host';
        row.requiresHost = requiresHost ?? null;
        row.hostVersion = hostVersion ?? null;
        report.counts.skipped += 1;
        pushError(
          'update',
          bundle.name,
          requiresHost
            ? `${candidate} 要求 DSH ${requiresHost}${hostVersion ? `，当前 ${hostVersion}` : ''}，已跳过升级`
            : `${candidate} 要求更高版本的 DSH，当前宿主不满足，已跳过升级`,
          null,
          {
            severity: 'warning',
            hint: requiresHost
              ? `这个版本需要 DSH ${requiresHost}（可能尚未标记为 latest 的预发布版本）。升级 DSH 后重新检查，升级按钮会自动恢复。`
              : '升级 DSH 后重新检查，升级按钮会自动恢复。',
          },
        );
        continue;
      }
      // The version lookup above may have awaited a slow registry; check the
      // current settings file again before deciding to install this row.
      const permission = autoUpdatePermission(options);
      if (permission.settings) report.settings = permission.settings;
      if (!permission.allowed) {
        row.status = 'skipped';
        row.note = options.allowUpdate === false ? 'deferred' : 'auto-update-off';
        report.counts.skipped += 1;
        continue;
      }

      const tracked = (report.plugins ?? []).find((item) => item.name === bundle.name);
      const releaseSource =
        tracked &&
        typeof tracked.source === 'string' &&
        tracked.source.startsWith('github:') &&
        (localArchive || githubSource)
          ? tracked.source
          : null;
      const lease = beginPackages(`update:${bundle.name}`);
      if (!lease) {
        row.status = 'skipped';
        row.note = 'deferred';
        report.counts.skipped += 1;
        continue;
      }
      let checkpoint = null;
      try {
        if (!isSelf) {
          let prepared;
          try {
            prepared = await checkpointForUpdate(bundle, candidate, 'update', Boolean(releaseSource));
          } catch (error) {
            row.status = 'failed';
            row.note = 'checkpoint-failed';
            pushError('checkpoint', bundle.name, error);
            continue;
          }
          if (prepared.alreadyCurrent) {
            // The disk already carries the target (or a newer) version. It
            // still has to be a complete install before we can call it current.
            const complete = await installedPackageComplete(profileRoot(), bundle.name, prepared.version);
            if (!complete.ok) {
              row.status = 'failed';
              row.note = 'install-incomplete';
              row.to = prepared.version;
              row.restorePoints = await restorePointsFor(bundle.name).catch(() => row.restorePoints ?? []);
              pushError(
                'update',
                bundle.name,
                installIncompleteText(bundle.name, prepared.version, complete.reason),
              );
              continue;
            }
            // Settle it once as an external update, not as one made by this cycle.
            await settleExternal(bundle.name, prepared.version);
            report.counts.current += 1;
            continue;
          }
          checkpoint = prepared.checkpoint;
          if (prepared.version !== bundle.version) {
            bundle = { ...bundle, version: prepared.version };
            row.from = prepared.version;
            row.rollback = rollbackFor(historyEntries, bundle.name, prepared.version);
          }
        }
        // Final gate right before the mutating call: checkpoint creation above
        // can await slow filesystem work, and the user may have disabled
        // auto-update in the meantime.
        const finalPermission = autoUpdatePermission(options);
        if (finalPermission.settings) report.settings = finalPermission.settings;
        if (!finalPermission.allowed) {
          if (checkpoint) {
            try {
              await deleteCheckpoint(profileRoot(), checkpoint.id);
            } catch {
              /* Best effort: an unused snapshot must not block the skip. */
            }
          }
          row.status = 'skipped';
          row.note = options.allowUpdate === false ? 'deferred' : 'auto-update-off';
          report.counts.skipped += 1;
          continue;
        }
        let result;
        if (isSelf && selfUpdateable) {
          const attempt = writeSelfUpdateState({
            from: bundle.version,
            to: candidate,
            at: Date.now(),
            phase: 'pending',
          });
          report.selfUpdate = { ...attempt, consumed: false };
        }
        if (localRepo && releaseSource) {
          // Automatic install of a GitHub release: download its tarball, then
          // hand the plugin manager a file: spec (updateBundle is registry-only).
          const [owner, repo] = releaseSource.slice('github:'.length).split('/');
          const released = await installGithubRelease(manager, bundle.name, owner, repo);
          result = released.done ? { result: released.done } : null;
        } else {
          const replacement = replacementInstallSpec(bundle, candidate);
          if (replacement) {
            const outcome = await reinstallBundleVersion(manager, bundle.name, bundle, replacement);
            result = { result: outcome.result };
          } else {
            result = await manager.updateBundle(bundle.name, candidate);
          }
        }
        // Strict: unknown or missing Host results are failures, a free-text
        // refusal never counts as success, and every success is confirmed
        // against the installed package.json rather than the tag we asked for.
        const outcome = await applyUpdateResult(row, result, bundle.name, {
          bundle,
          release: Boolean(releaseSource),
          checkpointId: checkpoint?.id ?? null,
          moveBucket: false,
        });
        if (isSelf && selfUpdateable) {
          const verdict = normalizeHostResult(result);
          const succeeded = outcome === 'updated' || outcome === 'current';
          const why = verdict.diagnostic || verdict.message || verdict.code || null;
          const attempt = writeSelfUpdateState({
            from: bundle.version,
            to: candidate,
            at: Date.now(),
            phase: succeeded ? 'succeeded' : 'failed',
            application: verdict.application,
            error: succeeded ? null : why || '宿主未能激活新版本',
          });
          report.selfUpdate = { ...attempt, consumed: false };
          if (row.status === 'updated' && row.note !== 'restart-required') row.note = 'self-updated';
          // A generic Host failure clears the row note in applyUpdateResult.
          // Keep our own explanation so "失败" never falls back to "最新".
          if (row.status === 'failed') row.note = 'self-update-failed';
        }
        if (
          !isSelf &&
          row.status === 'failed' &&
          checkpoint &&
          row.note !== 'update-failed-preserved' &&
          row.note !== 'install-incomplete'
        ) {
          const recovery = await restorePoint(manager, bundle.name, checkpoint, bundle);
          row.restorePoints = await restorePointsFor(bundle.name);
          row.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
          if (!recovery.ok) pushError('recovery', `${bundle.name}@${checkpoint.from}`, recovery.error || '恢复失败');
        }
        if (checkpoint && row.status === 'updated') row.restorePoints = await restorePointsFor(bundle.name);
        // A failed update already counted itself through `pushError`.
        if (outcome === 'updated') report.counts.updated += 1;
        else if (outcome === 'current') report.counts.current += 1;
        else if (outcome === 'skipped' || outcome === 'incompatible') report.counts.skipped += 1;
      } catch (error) {
        const described = describeError(error);
        const text = described.text || messageOf(error);
        if (/HMR transactions cannot be nested/.test(text)) {
          // The cycle inherited an activation transaction; the panel run installs it.
          row.status = 'skipped';
          row.note = 'deferred';
          report.counts.skipped += 1;
          if (isSelf && selfUpdateable) {
            // No self-upgrade was started: forget the pending hand-off so the
            // next cycle does not treat this skipped attempt as an interrupted install.
            clearSelfUpdateState();
            report.selfUpdate = null;
          }
          continue;
        }
        if (!isSelf) {
          const reconciled = await reconcileFailedPackage(bundle.name, candidate, error, {
            ambiguous: isAmbiguousUpdateFailure(error),
          });
          if (reconciled.action === 'external') {
            await settleExternal(bundle.name, reconciled.version);
            report.counts.current += 1;
            continue;
          }
          if (reconciled.action === 'incomplete') {
            row.status = 'failed';
            row.note = 'install-incomplete';
            row.to = reconciled.version;
            row.restorePoints = await restorePointsFor(bundle.name).catch(() => row.restorePoints ?? []);
            pushError(
              'update',
              bundle.name,
              `${text}；${installIncompleteText(bundle.name, reconciled.version, reconciled.incomplete)}`,
              null,
              { detail: error },
            );
            continue;
          }
          if (reconciled.action === 'preserve') {
            row.from = reconciled.version;
            row.to = reconciled.version;
            row.status = 'failed';
            row.note = 'update-failed-preserved';
            row.restorePoints = await restorePointsFor(bundle.name).catch(() => row.restorePoints ?? []);
            pushError('update', bundle.name, `${text}；${reconcileText.preserved(reconciled.version)}`, null, {
              detail: error,
            });
            continue;
          }
        }
        row.status = 'failed';
        row.note = 'update-threw';
        pushError('update', bundle.name, error);
        if (isSelf && selfUpdateable) {
          const attempt = writeSelfUpdateState({
            from: bundle.version,
            to: candidate,
            at: Date.now(),
            phase: 'failed',
            error: text,
          });
          report.selfUpdate = { ...attempt, consumed: false };
        }
        if (!isSelf && checkpoint) {
          const recovery = await restorePoint(manager, bundle.name, checkpoint, bundle);
          if (row.status === 'failed') {
            row.restorePoints = await restorePointsFor(bundle.name);
            if (recovery.ok) {
              row.note = 'update-failed-restored';
            } else {
              row.note = 'recovery-needed';
              pushError('recovery', `${bundle.name}@${checkpoint.from}`, recovery.error || '恢复失败');
            }
          } else if (!recovery.ok) {
            pushError('recovery', `${bundle.name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
        }
      } finally {
        endPackages(lease);
      }
    }
    markIgnoredChecks(report.plugins ?? [], report.settings ?? settings);
  } finally {
    report.running = false;
    report.finishedAt = Date.now();
    report.lastRunFailed = report.counts.failed > 0;
  }
}
