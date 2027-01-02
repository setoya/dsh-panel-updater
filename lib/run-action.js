import { SELF_NAME } from './constants.js';
import { probeCapabilities } from './manifests.js';
import { beginPackages, endPackages } from './locks.js';
import { categorize } from './health.js';
import { rollbackOptions, rollbackAction, checkpointAction, deleteRestoreAction, restorePointAction } from './actions-rollback.js';
import { upgradeAction } from './actions-upgrade.js';
import { repairAction, installDepsAction, setEnabledAction, uninstallAction } from './actions-maintenance.js';

export async function runAction(env, name, action, options = {}) {
  const { ctx } = env;
  const A = env.activation;
  // A registry-installed updater may hand its own upgrade to the Host's HMR
  // transaction. Uninstall, repair, dependency and rollback mutations on
  // itself remain forbidden; local checkouts are refused after listBundles.
  if (name === SELF_NAME && !['upgrade', 'set-enabled'].includes(action)) {
    return { ok: false, error: '更新器只能升级或启用/停用自身，不能对自己执行卸载、修复或回滚' };
  }
  if (A.actionInFlight) return { ok: false, error: '已有操作正在进行，请稍候' };
  if (A.inFlight || A.sourceReadInProgress) {
    return { ok: false, error: '正在检查插件或重读插件源，请稍候再试' };
  }
  const lease = beginPackages(`action:${name}:${action}`);
  if (!lease) return { ok: false, error: '另一个安装任务正在进行，请稍候' };
  A.actionInFlight = true;
  try {
  const manager = ctx.get('pluginManager');
  if (!manager) return { ok: false, error: 'the plugin manager service is unavailable' };
  const bundles = await manager.listBundles();
  const bundle = bundles.find((item) => item.name === name);
  if (!bundle) return { ok: false, error: `unknown plugin: ${name}` };
  const actionCapabilities = probeCapabilities(ctx).pluginManager.methods;
  const requireApi = (...methods) => {
    const missing = methods.filter((method) => !actionCapabilities[method]);
    if (missing.length === 0) return null;
    return {
      ok: false,
      status: 'unsupported',
      error: `当前 DSH 未提供 ${missing.map((method) => `pluginManager.${method}`).join('、')}，这项操作已停用；插件列表仍可使用。`,
    };
  };
  const selfUpdateable = name === SELF_NAME && categorize(bundle) === 'registry';
  if (name === SELF_NAME && action === 'upgrade' && !selfUpdateable) {
    return { ok: false, error: '这是本地或自定义安装的更新器，不会覆盖它的源码' };
  }

  const ac = { manager, bundle, actionCapabilities, requireApi, selfUpdateable };
  // `return await`: a bare `return promise` runs the finally block before the
  // action settles, releasing the package lock while installs still run.
  if (action === 'rollback-options') return await rollbackOptions(env, name, options, ac);
  if (action === 'rollback') return await rollbackAction(env, name, options, ac);
  if (action === 'checkpoint') return await checkpointAction(env, name, options, ac);
  if (action === 'delete-restore') return await deleteRestoreAction(env, name, options, ac);
  if (action === 'restore-point') return await restorePointAction(env, name, options, ac);
  if (action === 'upgrade') return await upgradeAction(env, name, options, ac);
  if (action === 'repair') return await repairAction(env, name, options, ac);
  if (action === 'set-enabled') return await setEnabledAction(env, name, options, ac);
  if (action === 'install-deps') return await installDepsAction(env, name, options, ac);
  if (action === 'uninstall') return await uninstallAction(env, name, options, ac);
  return { ok: false, error: `unknown action: ${action}` };
  } finally {
    A.actionInFlight = false;
    endPackages(lease);
    A.drainPendingWork();
  }
}
