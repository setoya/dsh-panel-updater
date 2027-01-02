import { checkDependencies, runtimeHealth } from './health.js';
import { manifestCache, readManifest } from './manifests.js';
import { report } from './report.js';
import { hostChangeOutcome } from './results.js';
import { messageOf } from './util.js';

/**
 * Run one Host manager call and turn its ChangeResult into a verdict. A call
 * that throws is a failure carrying its reason, never an escaping exception
 * and never a success.
 */
async function outcomeOf(subject, run) {
  try {
    return hostChangeOutcome(await run(), subject);
  } catch (error) {
    return { ok: false, application: null, error: `${subject}失败：${messageOf(error)}` };
  }
}

/**
 * Explain why a disable → enable pair did not remount the plugin: what failed,
 * which state the plugin is in now, and what the user can do about it.
 */
function remountFailure(off, on, wasEnabled) {
  const parts = [];
  if (!off.ok) parts.push(off.error);
  if (!on.ok) parts.push(on.error);
  if (off.ok && !on.ok) {
    const before =
      wasEnabled === true
        ? '该插件停用前处于启用状态'
        : wasEnabled === false
          ? '该插件停用前已处于停用状态'
          : '该插件停用前的状态未知';
    parts.push(`${before}；当前处于停用状态，请在 DSH 的插件管理中手动启用，或再次点击修复`);
  } else if (!off.ok && on.ok) {
    parts.push('停用未成功，无法确认扩展已重新挂载；请再次点击修复');
  } else {
    parts.push('请在 DSH 的插件管理中确认该插件的启用状态，或再次点击修复');
  }
  return parts.join('；');
}

// Phases a live Host entry is known to settle in. Anything else while the
// entry is enabled (including a missing entry) means it is still not loaded,
// so reporting "repaired" would be a false success.
const SETTLED_RUNTIME_PHASES = new Set([
  'active',
  'loaded',
  'ready',
  'running',
  'mounted',
  'succeeded',
  'ok',
]);

/**
 * Decide whether the refreshed runtime proves the plugin is healthy. The
 * caller must not turn a successful Host call into success on its own: the
 * whole point of refreshing is to check the state the user actually sees.
 */
function runtimeVerdict(verify, name) {
  if (!verify.ok) {
    return {
      ok: false,
      reason: `刷新插件运行状态失败：${verify.reason}`,
      failedIds: new Set(),
      unloadedIds: new Set(),
    };
  }
  const runtime = verify.runtime;
  const failedIds = new Set(
    runtime.rows.filter((item) => item.phase === 'failed' || item.diagnostic).map((item) => String(item.entryId ?? '')),
  );
  const unloadedIds = new Set(
    runtime.rows
      .filter(
        (item) =>
          item.enabled === false ||
          (item.enabled === true && item.phase !== 'failed' && !SETTLED_RUNTIME_PHASES.has(item.phase)),
      )
      .map((item) => String(item.entryId ?? '')),
  );
  if (runtime.failed > 0) {
    return {
      ok: false,
      reason: `刷新后仍有 ${runtime.failed} 个扩展处于失败状态`,
      failedIds,
      unloadedIds,
    };
  }
  if (unloadedIds.size > 0) {
    return {
      ok: false,
      reason: `刷新后仍有 ${unloadedIds.size} 个扩展未加载或处于停用状态`,
      failedIds,
      unloadedIds,
    };
  }
  if (verify.bundleEnabled === false) {
    return {
      ok: false,
      reason: `刷新后插件 ${name} 仍处于停用状态`,
      failedIds,
      unloadedIds,
    };
  }
  return { ok: true, reason: null, failedIds, unloadedIds };
}

export async function repairAction(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi } = ac;
  if (!actionCapabilities.setPluginEnabled && !actionCapabilities.setBundleEnabled) {
    return {
      ok: false,
      status: 'unsupported',
      error: '当前 DSH 未提供重新挂载扩展的接口；请先升级 dsh-panel-updater 或重启 DSH 后再试。',
    };
  }
  let live = [];
  if (actionCapabilities.listPlugins) {
    try {
      const listed = await manager.listPlugins();
      live = Array.isArray(listed) ? listed : [];
    } catch (error) {
      return {
        ok: false,
        status: 'repair-failed',
        error: `无法读取扩展的运行状态，未执行修复：${messageOf(error)}`,
      };
    }
  }
  /**
   * Remounting changes the live fibers, not the bundle's dependency graph.
   * Re-read them before answering so the row stops advertising a failure
   * the user has just repaired (and a second click is not offered).
   */
  const refreshRuntime = async () => {
    const target = report.plugins.find((item) => item.name === name);
    try {
      const freshEntries = await manager.listPlugins();
      if (!Array.isArray(freshEntries)) throw new Error('listPlugins 未返回数组');
      const map = new Map(
        freshEntries
          .filter((item) => item && item.entryId)
          .map((item) => [String(item.entryId), item]),
      );
      const freshBundles = await manager.listBundles();
      if (!Array.isArray(freshBundles)) throw new Error('listBundles 未返回数组');
      const fresh = freshBundles.find((item) => item && item.name === name);
      if (!fresh) return { ok: false, runtime: null, reason: `插件列表中未找到 ${name}` };
      const runtime = runtimeHealth(fresh, map);
      if (target) target.runtime = runtime;
      return {
        ok: true,
        runtime,
        bundleEnabled: typeof fresh.enabled === 'boolean' ? fresh.enabled : null,
        reason: null,
      };
    } catch (error) {
      return { ok: false, runtime: null, reason: messageOf(error) };
    }
  };
  const ids = new Set(
    (Array.isArray(bundle.rows) ? bundle.rows : [])
      .map((row) => String(row.entryId ?? ''))
      .filter(Boolean),
  );
  const broken = live.filter(
    (item) => item && ids.has(String(item.entryId)) && (item.fiberPhase === 'failed' || item.diagnostic),
  );
  if (broken.length > 0 && actionCapabilities.setPluginEnabled) {
    const blocked = requireApi('setPluginEnabled');
    if (blocked) return blocked;
    const rows = [];
    for (const item of broken) {
      const entryId = String(item.entryId);
      const wasEnabled = typeof item.enabled === 'boolean' ? item.enabled : null;
      // Always put the entry back on: a disable that was itself rejected does
      // not mean the extension should stay switched off.
      const off = await outcomeOf(`停用扩展 ${entryId}`, () => manager.setPluginEnabled(entryId, false));
      const on = await outcomeOf(`重新启用扩展 ${entryId}`, () => manager.setPluginEnabled(entryId, true));
      const ok = off.ok && on.ok;
      rows.push({
        entryId,
        ok,
        enabledBefore: wasEnabled,
        application: on.application ?? null,
        error: ok ? null : remountFailure(off, on, wasEnabled),
      });
    }
    const verify = await refreshRuntime();
    const verdict = runtimeVerdict(verify, name);
    if (!verdict.ok) {
      for (const row of rows) {
        if (
          row.ok &&
          (verdict.failedIds.has(row.entryId) ||
            verdict.unloadedIds.has(row.entryId) ||
            verify.ok === false ||
            verify.bundleEnabled === false)
        ) {
          row.ok = false;
          row.error = `宿主已执行重新挂载，但${verdict.reason}；请再次点击修复或在 DSH 的插件管理中确认该扩展的状态`;
        }
      }
    }
    const failed = rows.filter((row) => !row.ok);
    if (failed.length === 0) {
      if (!verdict.ok) {
        return {
          ok: false,
          status: 'repair-failed',
          rows,
          failed: 0,
          counts: { total: rows.length, applied: rows.length, failed: 0 },
          runtime: verify.runtime ?? null,
          warnings: [verdict.reason],
          error: `无法确认扩展已重新挂载：${verdict.reason}`,
        };
      }
      return { ok: true, status: 'repaired', rows };
    }
    return {
      ok: false,
      status: 'repair-failed',
      rows,
      failed: failed.length,
      counts: { total: rows.length, applied: rows.length - failed.length, failed: failed.length },
      ...(verdict.ok ? {} : { runtime: verify.runtime ?? null, warnings: [verdict.reason] }),
      error: `${failed.length}/${rows.length} 个扩展未能重新挂载：${failed
        .map((row) => `${row.entryId}：${row.error}`)
        .join('；')}`,
    };
  }
  const blocked = requireApi('setBundleEnabled');
  if (blocked) return blocked;
  const wasEnabled = typeof bundle.enabled === 'boolean' ? bundle.enabled : null;
  const off = await outcomeOf(`停用插件 ${name}`, () => manager.setBundleEnabled(name, false));
  const on = await outcomeOf(`重新启用插件 ${name}`, () => manager.setBundleEnabled(name, true));
  if (off.ok && on.ok) {
    const verify = await refreshRuntime();
    const verdict = runtimeVerdict(verify, name);
    // The Host command succeeding is not proof of recovery: the refreshed
    // runtime decides. Whether or not the Host offers per-entry toggles, a
    // still-failed (or still-unloaded) entry means this repair failed; never
    // report `remounted` over an unresolved failure.
    if (verdict.ok) {
      return {
        ok: true,
        status: 'remounted',
        application: on.application,
        enabledBefore: wasEnabled,
      };
    }
    return {
      ok: false,
      status: 'repair-failed',
      application: on.application ?? null,
      enabledBefore: wasEnabled,
      runtime: verify.runtime ?? null,
      warnings: [verdict.reason],
      error: `重新挂载指令已执行，但无法确认插件 ${name} 已恢复：${verdict.reason}；请在 DSH 的插件管理中确认，或再次点击修复`,
    };
  }
  return {
    ok: false,
    status: 'repair-failed',
    application: on.application ?? null,
    enabledBefore: wasEnabled,
    error: `无法重新挂载插件 ${name}：${remountFailure(off, on, wasEnabled)}`,
  };
}

export async function setEnabledAction(env, name, options, ac) {
  const { manager, bundle, actionCapabilities, requireApi } = ac;
  if (typeof options?.enabled !== 'boolean') {
    return { ok: false, status: 'invalid-request', error: 'enabled must be true or false' };
  }
  const blocked = requireApi('setBundleEnabled');
  if (blocked) return blocked;
  const enabled = options.enabled;
  const verb = enabled ? '启用' : '关闭';
  const previousEnabled = typeof bundle.enabled === 'boolean' ? bundle.enabled : null;
  const changed = await outcomeOf(`${verb}插件 ${name}`, () => manager.setBundleEnabled(name, enabled));
  if (!changed.ok) {
    return {
      ok: false,
      status: enabled ? 'enable-failed' : 'disable-failed',
      application: changed.application ?? null,
      error: changed.error,
    };
  }
  try {
    const freshBundles = await manager.listBundles();
    if (!Array.isArray(freshBundles)) throw new Error('listBundles 未返回数组');
    const fresh = freshBundles.find((item) => item && item.name === name);
    if (!fresh) throw new Error(`插件列表中未找到 ${name}`);
    const target = report.plugins.find((item) => item && item.name === name);
    const actual = typeof fresh.enabled === 'boolean' ? fresh.enabled : null;
    let runtime = null;
    if (actionCapabilities.listPlugins) {
      const listed = await manager.listPlugins();
      if (!Array.isArray(listed)) throw new Error('listPlugins 未返回数组');
      const map = new Map(
        listed
          .filter((item) => item && item.entryId)
          .map((item) => [String(item.entryId), item]),
      );
      runtime = runtimeHealth(fresh, map);
      if (target) target.runtime = runtime;
    }
    if (target) target.enabled = actual === null ? target.enabled : actual;
    if (target && changed.application === 'restart-required') target.note = 'restart-required';
    if (actual !== enabled) {
      return {
        ok: false,
        status: 'state-mismatch',
        application: changed.application ?? null,
        enabled: actual,
        error: `${verb}插件 ${name} 后刷新状态仍为${actual === false ? '停用' : actual === true ? '启用' : '未知'}，操作未生效；请刷新后重试。`,
      };
    }
    return {
      ok: true,
      status: enabled ? 'enabled' : 'disabled',
      application: changed.application,
      enabled,
      previousEnabled,
      runtime,
    };
  } catch (error) {
    return {
      ok: false,
      status: 'state-unconfirmed',
      application: changed.application ?? null,
      error: `宿主已执行${verb}插件 ${name} 的请求，但刷新状态失败：${messageOf(error)}；请刷新面板核对实际状态后再试。`,
    };
  }
}

export async function installDepsAction(env, name, options, ac) {
  const { manager, requireApi } = ac;
  const blocked = requireApi('installBundle');
  if (blocked) return blocked;
  // Only a peer the market lists is installable: `installBundle` refuses a
  // plain library and rolls the profile back, so never offer to try.
  const row = report.plugins.find((item) => item.name === name);
  const allowed = (Array.isArray(row?.deps?.installable) ? row.deps.installable : []).filter(
    (dep) => typeof dep === 'string' && dep,
  );
  const missing = Array.isArray(row?.deps?.missing) ? row.deps.missing : [];
  if (allowed.length === 0) {
    return { ok: true, status: 'not-installable', missing };
  }
  const rows = [];
  for (const dep of allowed) {
    const outcome = await outcomeOf(`安装依赖 ${dep}`, () => manager.installBundle(dep));
    rows.push({
      name: dep,
      ok: outcome.ok,
      application: outcome.application,
      error: outcome.error,
    });
  }
  const failed = rows.filter((item) => !item.ok);
  const counts = { total: rows.length, applied: rows.length - failed.length, failed: failed.length };

  // Re-read the profile after the installs: the row must stop advertising a
  // dependency the Host has just installed, and keep the one still missing.
  // The per-package manifest cache is evicted first because the engine only
  // clears it at the start of its own scan.
  for (const dep of allowed) manifestCache.delete(dep);
  const manifest = readManifest(name);
  let remaining;
  let incompatible = [];
  let complete = false;
  if (manifest) {
    const fresh = checkDependencies(name, manifest);
    fresh.installable = fresh.missing.filter((dep) => allowed.includes(dep));
    remaining = fresh.missing;
    incompatible = fresh.incompatible;
    complete = fresh.complete === true && remaining.length === 0;
    if (row) row.deps = fresh;
  } else {
    const installed = new Set(rows.filter((item) => item.ok).map((item) => item.name));
    remaining = missing.filter((dep) => !installed.has(dep));
    complete = remaining.length === 0;
  }
  const restartRequired = rows.filter((item) => item.ok && item.application === 'restart-required').length > 0;
  const residual = [];
  if (remaining.length > 0) residual.push(`仍缺少 ${remaining.join('、')}`);
  if (incompatible.length > 0) {
    residual.push(
      `版本不兼容：${incompatible
        .map((item) => `${item.name}（需要 ${item.range}，已安装 ${item.installed ?? '未知'}）`)
        .join('、')}`,
    );
  }

  if (failed.length === 0 && complete) {
    return {
      ok: true,
      status: 'installed',
      rows,
      counts,
      missing: remaining,
      ...(restartRequired ? { restartRequired: true } : {}),
    };
  }
  if (failed.length === 0) {
    return {
      ok: false,
      status: 'incomplete',
      rows,
      failed: 0,
      counts,
      missing: remaining,
      incompatible,
      error: `依赖安装后仍未满足，不能确认安装成功：${residual.join('；') || '依赖状态不完整'}${restartRequired ? '（部分变更需重启 DSH 后生效）' : ''}`,
    };
  }
  return {
    ok: false,
    status: counts.applied > 0 ? 'partial' : 'install-failed',
    rows,
    failed: counts.failed,
    counts,
    missing: remaining,
    incompatible,
    error: `${counts.failed}/${counts.total} 个依赖未能安装：${failed
      .map((item) => `${item.name}：${item.error}`)
      .join('；')}${residual.length > 0 ? `；${residual.join('；')}` : ''}`,
  };
}

export async function uninstallAction(env, name, options, ac) {
  const { manager, requireApi } = ac;
  const blocked = requireApi('removeBundle');
  if (blocked) return blocked;
  // Removing a bundle reloads the profile's plugin graph; the updater refuses to
  // do that to itself at the top of runAction, so it keeps running.
  const outcome = await outcomeOf(`卸载插件 ${name}`, () => manager.removeBundle(name));
  if (!outcome.ok) {
    // Nothing was removed: keep the row and report why.
    return {
      ok: false,
      status: 'uninstall-failed',
      application: outcome.application,
      error: outcome.error,
    };
  }
  // The row is gone from this profile now, so it must not survive in the report.
  report.plugins = (report.plugins ?? []).filter((row) => row.name !== name);
  if (report.counts.checked > 0) report.counts.checked = Math.max(0, report.counts.checked - 1);
  // Removing a bundle is a real profile change just like an install or a
  // rollback. Advance the same sequence so an open panel reloads once the
  // action is idle, instead of keeping the removed row on screen.
  report.installSeq = (report.installSeq ?? 0) + 1;
  return { ok: true, status: 'uninstalled', application: outcome.application };
}
