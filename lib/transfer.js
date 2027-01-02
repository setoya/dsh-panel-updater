import { safeSpec } from './checkpoints.js';
import { SELF_NAME } from './constants.js';
import { messageOf } from './util.js';
import { readSettings, validateSettingsValue, writeSettings } from './settings.js';
import { report } from './report.js';
import { readManifest } from './manifests.js';
import { portableInstallSpec, platformMeta } from './specs.js';
import { beginPackages, endPackages, packagesInUse } from './locks.js';
import { changeApplied, failureText, normalizeHostResult } from './results.js';

const SYNC_VERSIONS = new Set([1, 2]);

function exportIncompleteError(message) {
  const error = new Error(message);
  error.code = 'EXPORT_INCOMPLETE';
  return error;
}

/**
 * Why the current report may not be exported as a portable snapshot. A scan
 * that has not finished must never look like a profile with no plugins, and
 * the same applies while bulk/synchronization work is rewriting the profile.
 */
export function exportReadinessError() {
  if (report.running === true) return '插件检查正在进行中，报告尚未完成，暂不能导出';
  if (report.upgradeAll && report.upgradeAll.running) return '批量升级正在进行中，暂不能导出';
  if (report.sync && report.sync.running) return '同步安装正在进行中，暂不能导出';
  if (report.accountSync && report.accountSync.running) return '账号同步正在进行中，暂不能导出';
  if (packagesInUse()) return '插件安装或修复操作正在进行中，暂不能导出';
  if (!Array.isArray(report.plugins)) return '插件检查报告缺少有效插件清单，暂不能导出';
  if (report.startedAt == null || report.finishedAt == null) {
    return '尚未完成一次插件检查（没有可用的完整报告），暂不能导出';
  }
  if (report.plugins.length === 0) {
    const errors = Array.isArray(report.errors) ? report.errors : [];
    if (errors.some((entry) => entry && entry.severity !== 'warning')) {
      return '最近一次插件检查未成功完成（清单为空且存在错误），暂不能导出';
    }
  }
  return null;
}

export const buildExportDocument = () => {
  const incomplete = exportReadinessError();
  if (incomplete) throw exportIncompleteError(incomplete);
  return {
    format: 'dsh-updater/sync',
    version: 1,
    exportedAt: Date.now(),
    settings: readSettings(),
    plugins: report.plugins.map((row) => ({
      name: row.name,
      version: row.from,
      spec: safeSpec(row.spec || row.name),
      /** Portable source, so file:-installed plugins can still move to another device. */
      remote: row.remote ? { ...row.remote, spec: safeSpec(row.remote.spec) } : null,
      category: row.category,
      enabled: row.enabled !== false,
      platform: platformMeta(readManifest(row.name)),
    })),
  };
};

export async function runImport(env, document) {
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
  if (!beginPackages()) return false;
  report.sync = { running: true, startedAt: Date.now(), finishedAt: null, items: [], error: null };
  try {
    if (!manager) throw new Error('插件管理服务不可用');
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
      throw new Error('文件内容不是有效的配置文档');
    }
    if (document.format !== 'dsh-updater/sync') {
      // A settings file sits in the same directory as the export; accept it
      // rather than telling the user their own file is wrong.
      const looksLikeSettings =
        'autoCheck' in document ||
        'intervalMinutes' in document ||
        'autoUpdate' in document ||
        'checkOnStartup' in document;
      if (looksLikeSettings) {
        const validation = validateSettingsValue(document);
        if (!validation.ok) throw new Error(`设置文件无效：${validation.error}`);
        report.settings = writeSettings(document);
        if (typeof A.reschedule === 'function') A.reschedule();
        report.sync.settingsOnly = true;
        return;
      }
      throw new Error(
        '这个文件不是更新器导出的同步配置（缺少 format: dsh-updater/sync）。面板里的同步已改为「从账号同步」，请用那个入口。',
      );
    }
    if (!Number.isInteger(document.version) || !SYNC_VERSIONS.has(document.version)) {
      throw new Error(`不支持的同步文档版本：${String(document.version)}（当前支持 ${[...SYNC_VERSIONS].join('、')}）`);
    }
    if (document.settings !== undefined && document.settings !== null) {
      if (typeof document.settings !== 'object' || Array.isArray(document.settings)) {
        throw new Error('同步文档的 settings 字段不是对象');
      }
      const validation = validateSettingsValue(document.settings);
      if (!validation.ok) throw new Error(`同步文档中的设置无效：${validation.error}`);
    }
    if (document.plugins !== undefined && !Array.isArray(document.plugins)) {
      throw new Error('同步文档的 plugins 字段不是数组');
    }
    const plugins = Array.isArray(document.plugins) ? document.plugins : [];
    for (const plugin of plugins) {
      if (!plugin || typeof plugin !== 'object' || Array.isArray(plugin)) {
        throw new Error('同步文档的 plugins 包含无效条目');
      }
      if (plugin.name !== undefined && typeof plugin.name !== 'string') {
        throw new Error('同步文档的 plugins 包含无效的 name 字段');
      }
      if (plugin.version !== undefined && plugin.version !== null && typeof plugin.version !== 'string') {
        throw new Error('同步文档的 plugins 包含无效的 version 字段');
      }
      if (plugin.spec !== undefined && plugin.spec !== null && typeof plugin.spec !== 'string') {
        throw new Error('同步文档的 plugins 包含无效的 spec 字段');
      }
    }
    if (typeof manager.listBundles !== 'function') {
      throw new Error('当前宿主不支持读取插件列表（缺少 listBundles），导入已取消');
    }
    const bundles = await manager.listBundles();
    if (!Array.isArray(bundles)) {
      throw new Error('宿主返回的插件列表格式无效，导入已取消');
    }
    const installed = new Map(bundles.map((item) => [item.name, item]));
    // Build the whole plan before touching settings or installing anything:
    // a failed lookup must leave the existing configuration untouched.
    const plan = [];
    const seen = new Set();
    for (const plugin of plugins) {
      const name = String(plugin && plugin.name ? plugin.name : '');
      if (!name || name === SELF_NAME || seen.has(name)) continue;
      seen.add(name);
      const current = installed.get(name);
      if (current) {
        plan.push({ type: 'present', name, version: current.version ?? null, wanted: plugin.version ?? null });
        continue;
      }
      const spec = String(plugin.spec ?? '');
      const remote = plugin.remote && typeof plugin.remote === 'object' && typeof plugin.remote.spec === 'string'
        ? { spec: plugin.remote.spec, kind: plugin.remote.kind }
        : null;
      // Only a registry, npm alias, Git, or archive URL may cross a device
      // boundary. Use one anchored validator so `pkg@file:` cannot sneak in.
      const normalizedSpec = portableInstallSpec(name, remote, spec);
      if (!normalizedSpec) {
        plan.push({ type: 'manual', name });
        continue;
      }
      plan.push({ type: 'install', name, spec: normalizedSpec });
    }
    if (plan.some((entry) => entry.type === 'install') && typeof manager.installBundle !== 'function') {
      throw new Error('当前宿主不支持安装插件（缺少 installBundle），导入已取消');
    }
    if (document.settings) {
      report.settings = writeSettings(document.settings);
      if (typeof A.reschedule === 'function') A.reschedule();
    }
    for (const entry of plan) {
      if (entry.type === 'present') {
        report.sync.items.push({
          name: entry.name,
          status: 'present',
          version: entry.version,
          wanted: entry.wanted,
        });
        continue;
      }
      if (entry.type === 'manual') {
        report.sync.items.push({ name: entry.name, status: 'manual', reason: 'local-path' });
        continue;
      }
      try {
        const result = await manager.installBundle(entry.spec);
        const verdict = normalizeHostResult(result);
        const ok = changeApplied(result);
        report.sync.items.push({
          name: entry.name,
          status: ok ? 'installed' : 'failed',
          reason: ok
            ? verdict.application === 'restart-required' ? 'restart-required' : null
            : failureText(result, '安装未完成'),
        });
      } catch (error) {
        report.sync.items.push({ name: entry.name, status: 'failed', reason: messageOf(error) });
      }
    }
  } catch (error) {
    if (!report.sync) report.sync = { items: [] };
    report.sync.error = messageOf(error);
  } finally {
    report.sync.running = false;
    report.sync.finishedAt = Date.now();
    endPackages();
    A.drainPendingWork();
  }
}
