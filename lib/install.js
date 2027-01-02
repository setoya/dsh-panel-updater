import { messageOf } from './util.js';
import { aliasTarget } from './manifests.js';
import { npmArchiveSource } from './specs.js';

/** Host ChangeResult applications that really applied a change. */
const APPLIED = new Set(['applied', 'restart-required']);

/**
 * Read a manager result strictly. Kept local (not imported from results.js)
 * because install.js sits below restore.js in the import graph; a missing or
 * unknown application is never a success.
 */
function readChange(raw) {
  const holder = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const change =
    holder && holder.result && typeof holder.result === 'object' && !Array.isArray(holder.result)
      ? holder.result
      : holder;
  const application = change && typeof change.application === 'string' ? change.application : null;
  const error = change && change.error ? change.error : null;
  const ok = Boolean(change && APPLIED.has(application) && !error);
  const text = [error?.code, error?.diagnostic, error?.message].filter(Boolean).join(' ');
  return { change, application, error, ok, text };
}

export async function reinstallBundleVersion(manager, name, bundle, spec) {
  const alias = aliasTarget(bundle.source);
  const archive = npmArchiveSource(bundle);
  const previousSpec =
    alias && alias.name
      ? `${name}@npm:${alias.name}@${bundle.version}`
      : archive
        ? archive.url
        : `${name}@${bundle.version}`;
  let removal;
  try {
    removal = await manager.removeBundle(name);
  } catch (error) {
    return { result: { application: 'failed', error: { code: 'operation-error', diagnostic: messageOf(error) } } };
  }
  const removed = readChange(removal);
  if (!removed.ok) {
    if (removed.change) return { result: removed.change };
    return {
      result: {
        application: 'failed',
        error: { code: 'operation-error', diagnostic: `卸载 ${name} 未返回可确认的结果` },
      },
    };
  }
  let installed;
  try {
    installed = await manager.installBundle(spec);
  } catch (error) {
    installed = { application: 'failed', error: { code: 'operation-error', diagnostic: messageOf(error) } };
  }
  const installedChange = readChange(installed);
  if (installedChange.ok) return { result: installedChange.change };
  const failure = installedChange.change ?? {
    application: 'failed',
    error: { code: 'operation-error', diagnostic: `安装 ${spec} 未返回可确认的结果` },
  };
  let restored;
  try {
    restored = await manager.installBundle(previousSpec);
  } catch (restoreError) {
    restored = { application: 'failed', error: { code: 'operation-error', diagnostic: messageOf(restoreError) } };
  }
  const restoredChange = readChange(restored);
  if (!restoredChange.ok) {
    const why = failure.error?.diagnostic || failure.error?.message || failure.error?.code || `安装 ${spec} 失败`;
    const restoreReason = restoredChange.text || '未知原因';
    return {
      result: {
        application: 'failed',
        error: {
          code: 'restore-failed',
          diagnostic: `${why}；恢复 ${name}@${bundle.version} 也未成功：${restoreReason}`,
        },
      },
    };
  }
  // Disk is restored to the previous version; still report the failed install
  // so the caller does not record an update that never applied.
  return { result: failure };
}
