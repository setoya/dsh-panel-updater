import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This file lives beside the helper, so a packaged or linked plugin both work. */
const HELPER_PATH = fileURLToPath(new URL('./restart-helper.js', import.meta.url));

/**
 * Only the Electron desktop host can restart the application. The host runs
 * through Electron-as-Node, so its parent process is the Electron main
 * process; the two PIDs are deliberately never taken from user input.
 */
export function desktopRestartPlan(options = {}) {
  const env = options.env ?? process.env;
  const hostPid = Number(options.pid ?? process.pid);
  const mainPid = Number(options.ppid ?? process.ppid);
  const hostExecutable = String(options.execPath ?? process.execPath).trim();
  const configuredExecutable = typeof env.DSH_NODE_EXECUTABLE === 'string' ? env.DSH_NODE_EXECUTABLE.trim() : '';
  const executable = configuredExecutable || hostExecutable;
  const fileExists = options.fileExists ?? existsSync;
  // The Host is spawned by the Desktop main process through Electron-as-Node,
  // so process.execPath is the Desktop executable. DSH_NODE_EXECUTABLE is only
  // injected into child shell environments, not into the Host itself, so it
  // cannot be required here. A plain Node/web Host has no Electron runtime and
  // must not be relaunched as a desktop app.
  const electronRuntime = options.isElectron ?? Boolean(process.versions?.electron);
  if (electronRuntime !== true || !executable) return null;
  if (executable.toLowerCase() !== hostExecutable.toLowerCase()) return null;
  if (!Number.isInteger(hostPid) || hostPid <= 1) return null;
  if (!Number.isInteger(mainPid) || mainPid <= 1 || mainPid === hostPid) return null;
  if (!fileExists(executable)) return null;
  return Object.freeze({
    executable,
    hostPid,
    mainPid,
    cwd: dirname(executable),
  });
}

/**
 * Start a detached helper and resolve only after the process has actually
 * spawned. The helper waits briefly before stopping the old app and opening a
 * fresh desktop process, so the HTTP answer and UI update are not cut short.
 */
export function launchDesktopRestart(plan, options = {}) {
  if (!plan) {
    return Promise.resolve({ ok: false, error: '当前不是可自动重启的桌面 DSH 宿主，请手动退出并重新打开 DSH。' });
  }
  const spawnImpl = options.spawn ?? spawn;
  const execPath = options.execPath ?? process.execPath;
  const spawnTimeoutMs = Number.isFinite(options.spawnTimeoutMs) && options.spawnTimeoutMs > 0
    ? options.spawnTimeoutMs
    : 5_000;
  const payload = Buffer.from(JSON.stringify(plan), 'utf8').toString('base64');
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let child;
    try {
      child = spawnImpl(execPath, [HELPER_PATH, payload], {
        cwd: plan.cwd && existsSync(plan.cwd) ? plan.cwd : undefined,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, ...(options.env ?? {}), ELECTRON_RUN_AS_NODE: '1' },
      });
    } catch (error) {
      finish({ ok: false, error: `无法启动重启助手：${error instanceof Error ? error.message : String(error)}` });
      return;
    }
    child.once('error', (error) => {
      finish({ ok: false, error: `无法启动重启助手：${error instanceof Error ? error.message : String(error)}` });
    });
    child.once('spawn', () => {
      try {
        child.unref();
      } catch {
        /* spawn already succeeded; unref is best effort */
      }
      finish({ ok: true, restarting: true });
    });
    const fallback = setTimeout(() => {
      if (settled) return;
      try {
        if (child && typeof child.kill === 'function') child.kill();
      } catch {
        /* the spawn never acknowledged; the timeout still reports failure */
      }
      finish({ ok: false, error: '重启助手未能在超时前启动，请手动重启 DSH。' });
    }, spawnTimeoutMs);
    if (typeof fallback.unref === 'function') fallback.unref();
  });
}
