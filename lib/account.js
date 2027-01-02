import { safeSpec } from './checkpoints.js';
import { SELF_NAME } from './constants.js';
import { messageOf, writeTextAtomic, readJsonWithBackup } from './util.js';
import { syncRoot, detectSyncedFolder, accountSnapshotFile } from './paths.js';
import { readSettings } from './settings.js';
import { report } from './report.js';
import { readManifest } from './manifests.js';
import { sourceKind, installableSpec, portableInstallSpec, platformSupport, platformMeta } from './specs.js';
import { beginPackages, endPackages, packagesInUse } from './locks.js';
import { changeApplied, failureText, normalizeHostResult } from './results.js';

export async function readAccount(ctx) {
  const account = ctx.get('deepseekAccount');
  if (!account) return { available: false, signedIn: false, userId: null, deviceId: null };
  let signedIn = false;
  try {
    const view = await account.getState();
    signedIn = Boolean(view && view.status === 'credential-stored');
  } catch {
    signedIn = false;
  }
  let userId = null;
  let deviceId = null;
  try {
    const identity = await account.getDeviceIdentity();
    if (identity) {
      userId = identity.userId ? String(identity.userId) : null;
      deviceId = identity.deviceId ? String(identity.deviceId) : null;
    }
  } catch {
    /* identity is optional */
  }
  return { available: true, signedIn, userId, deviceId };
}

export const accountKey = async (ctx) => {
  const account = await readAccount(ctx);
  return { account, key: account.userId || account.deviceId || 'anonymous' };
};

export const accountStatus = async (ctx) => {
  const { account, key } = await accountKey(ctx);
  const root = syncRoot();
  let snapshot = { exists: false, savedAt: null, count: 0 };
  try {
    const parsed = readJsonWithBackup(accountSnapshotFile(key));
    if (!parsed || typeof parsed !== 'object') throw new Error('没有可用快照');
    snapshot = {
      exists: true,
      savedAt: parsed.exportedAt ?? null,
      count: Array.isArray(parsed.plugins) ? parsed.plugins.length : 0,
    };
  } catch {
    /* no snapshot yet */
  }
  return {
    ok: true,
    account,
    key,
    root,
    syncedFolder: detectSyncedFolder(root),
    snapshot,
  };
};

function snapshotCompletenessError() {
  if (report.running === true) return '插件检查正在进行中，报告尚未完成，快照未保存';
  if (!Array.isArray(report.plugins)) return '插件检查报告缺少有效插件清单，快照未保存';
  if (report.plugins.length === 0) {
    const errors = Array.isArray(report.errors) ? report.errors : [];
    if (errors.some((entry) => entry && entry.severity !== 'warning')) {
      return '最近一次插件检查未成功完成（清单为空且存在错误），快照未保存';
    }
    // An empty list is only a real result once a scan has both started and
    // finished. The report's pre-scan shape ({startedAt:null, finishedAt:null,
    // running:false, plugins:[]}) must not wipe a previously saved snapshot.
    if (report.startedAt == null || report.finishedAt == null) {
      return '插件检查尚未完成（没有可用的完成报告），空清单不能作为快照保存';
    }
  }
  return null;
}

export const saveAccountSnapshot = async (ctx) => {
  const { account, key } = await accountKey(ctx);
  const incomplete = snapshotCompletenessError();
  if (incomplete) return { ok: false, error: incomplete };
  const document = {
    format: 'dsh-updater/sync',
    version: 2,
    exportedAt: Date.now(),
    account: { userId: account.userId, deviceId: account.deviceId },
    settings: readSettings(),
    plugins: (report.plugins ?? [])
      .filter((row) => row.name !== SELF_NAME)
      .map((row) => ({
        name: row.name,
        version: row.from,
        spec: safeSpec(row.spec || row.name),
        /** The portable source another device can install from. */
        remote: row.remote
          ? { ...row.remote, spec: safeSpec(row.remote.spec) }
          : null,
        category: row.category,
        enabled: row.enabled !== false,
        platform: platformMeta(readManifest(row.name)),
      })),
  };
  try {
    const target = accountSnapshotFile(key);
    writeTextAtomic(target, `${JSON.stringify(document, null, 2)}\n`);
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
  return { ok: true, savedAt: document.exportedAt, count: document.plugins.length, key };
};

export const previewAccount = async (ctx, device) => {
  const { account, key } = await accountKey(ctx);
  let document;
  try {
    document = readJsonWithBackup(accountSnapshotFile(key));
    if (!document || typeof document !== 'object') throw new Error('快照为空或已损坏');
  } catch (error) {
    return { ok: false, error: `这个账号还没有可用的插件快照（${messageOf(error)}）` };
  }
  const manager = ctx.get('pluginManager');
  let bundles = [];
  if (manager) {
    try {
      bundles = await manager.listBundles();
    } catch {
      bundles = [];
    }
  }
  const installed = new Map(bundles.map((item) => [item.name, item]));
  const seenNames = new Set();
  const items = (Array.isArray(document.plugins) ? document.plugins : [])
    .filter((plugin) => plugin && typeof plugin === 'object' && !Array.isArray(plugin))
    .filter((plugin) => {
      const name = String(plugin.name ?? '');
      if (!name || name === SELF_NAME || seenNames.has(name)) return false;
      seenNames.add(name);
      return true;
    })
    .map((plugin) => {
    const name = String(plugin.name ?? '');
    const current = installed.get(name);
    const meta = plugin.platform ?? platformMeta(readManifest(name));
    const support = platformSupport(meta, device);
    const spec = String(plugin.spec ?? name);
    const remote = plugin.remote && plugin.remote.spec ? plugin.remote : null;
    const displaySpec = remote ? String(remote.spec) : spec;
    const kind = remote ? String(remote.kind || sourceKind(displaySpec)) : sourceKind(spec);
    const installSpec = portableInstallSpec(name, remote, spec);
    return {
      name,
      version: plugin.version ?? null,
      spec,
      displaySpec,
      kind,
      portable: Boolean(installSpec),
      installSpec,
      installed: Boolean(current),
      installedVersion: current ? current.version ?? null : null,
      compatible: support.compatible,
      compatReason: support.reason,
      local: /^(file|link):/i.test(spec),
      installable: installableSpec(spec),
      newest: (() => {
        const row = (report.plugins ?? []).find((entry) => entry.name === name);
        return row && row.to ? row.to : null;
      })(),
    };
  });
  return { ok: true, account, key, savedAt: document.exportedAt ?? null, device, items };
};

export async function applyAccount(env, names, device) {
  const { ctx } = env;
  const A = env.activation;
  const manager = ctx.get('pluginManager');
  const wanted = [...new Set(Array.isArray(names) ? names.map(String).filter(Boolean) : [])];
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
  if (!beginPackages()) return false;
  report.accountSync = {
    running: true,
    startedAt: Date.now(),
    finishedAt: null,
    total: wanted.length,
    items: [],
    error: null,
  };
  try {
    if (!manager) throw new Error('插件管理服务不可用');
    const preview = await previewAccount(ctx, device);
    if (!preview.ok) throw new Error(preview.error);
    const selected = preview.items.filter((item) => wanted.includes(item.name));
    const selectedNames = new Set(selected.map((item) => item.name));
    for (const name of wanted) {
      if (!selectedNames.has(name)) {
        report.accountSync.items.push({
          name,
          status: 'failed',
          reason: '快照里没有这个插件，或该条目只属于更新器自身',
        });
      }
    }
    for (const item of selected) {
      if (!item.compatible) {
        report.accountSync.items.push({
          name: item.name,
          status: 'skipped',
          reason: `当前设备不支持：${item.compatReason}`,
        });
        continue;
      }
      if (item.installed) {
        report.accountSync.items.push({ name: item.name, status: 'present' });
        continue;
      }
      if (!item.portable || !item.installSpec) {
        report.accountSync.items.push({
          name: item.name,
          status: 'manual',
          reason: '没有可远程安装的源，需要手动拷贝',
        });
        continue;
      }
      try {
        const result = await manager.installBundle(item.installSpec);
        const verdict = normalizeHostResult(result);
        const ok = changeApplied(result);
        report.accountSync.items.push({
          name: item.name,
          status: ok ? 'installed' : 'failed',
          reason: ok
            ? verdict.application === 'restart-required' ? 'restart-required' : null
            : failureText(result, '安装未完成'),
        });
      } catch (error) {
        report.accountSync.items.push({ name: item.name, status: 'failed', reason: messageOf(error) });
      }
    }
  } catch (error) {
    report.accountSync.error = messageOf(error);
  } finally {
    report.accountSync.running = false;
    report.accountSync.finishedAt = Date.now();
    endPackages();
    A.drainPendingWork();
  }
}
