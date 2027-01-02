import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function waitGone(pid, milliseconds) {
  const until = Date.now() + milliseconds;
  while (isAlive(pid) && Date.now() < until) {
    await delay(120);
  }
  return !isAlive(pid);
}

async function stopPid(pid) {
  if (!isAlive(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
  if (await waitGone(pid, 1_800)) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
  await waitGone(pid, 4_000);
}

function fail(message) {
  try {
    writeFileSync(join(tmpdir(), 'dsh-panel-updater-restart.log'), `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch {
    /* the detached helper must never crash while reporting its own failure */
  }
  process.exitCode = 1;
}

function readDesktopArgs(mainPid) {
  if (process.platform !== 'win32') return [];
  try {
    const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const commandLine = execFileSync(powershell, [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${mainPid}").CommandLine`,
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 4_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const match = /(?:^|\s)--user-data-dir(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(commandLine);
    const userDataDir = match?.[1] ?? match?.[2] ?? match?.[3];
    return userDataDir ? [`--user-data-dir=${userDataDir}`] : [];
  } catch {
    return [];
  }
}

export function readPlan(raw) {
  if (!raw) throw new Error('missing restart plan');
  const plan = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  const hostPid = Number(plan.hostPid);
  const mainPid = Number(plan.mainPid);
  if (!Number.isInteger(hostPid) || hostPid <= 1) throw new Error('invalid host pid');
  if (!Number.isInteger(mainPid) || mainPid <= 1 || mainPid === hostPid) throw new Error('invalid desktop pid');
  if (typeof plan.executable !== 'string' || !existsSync(plan.executable)) throw new Error('desktop executable is missing');
  return { hostPid, mainPid, executable: plan.executable };
}

export function relaunchEnvironment(source = process.env) {
  const env = { ...source };
  delete env.ELECTRON_RUN_AS_NODE;
  for (const key of Object.keys(env)) {
    if (key.startsWith('DSH_') && key !== 'DSH_HOME') delete env[key];
  }
  return env;
}

export async function main() {
  let plan;
  try {
    plan = readPlan(process.argv[2]);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
    return;
  }

  // Let the route answer and the page show its "restarting" state before the
  // host disappears. This helper is detached and has no inherited stdio.
  await delay(1_300);
  const desktopArgs = readDesktopArgs(plan.mainPid);
  await stopPid(plan.mainPid);
  await stopPid(plan.hostPid);
  await delay(450);

  const env = relaunchEnvironment(process.env);
  try {
    const child = spawn(plan.executable, desktopArgs, {
      cwd: dirname(plan.executable),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env,
    });
    child.once('error', (error) => fail(`relaunch failed: ${error.message}`));
    child.unref();
  } catch (error) {
    fail(`relaunch failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
const modulePath = resolve(fileURLToPath(import.meta.url));
if (invokedPath && (process.platform === 'win32' ? invokedPath.toLowerCase() === modulePath.toLowerCase() : invokedPath === modulePath)) {
  void main();
}
