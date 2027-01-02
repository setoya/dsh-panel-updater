import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopRestartPlan, launchDesktopRestart } from '../lib/restart.js';
import { readPlan, relaunchEnvironment } from '../lib/restart-helper.js';

const self = fileURLToPath(import.meta.url);
assert.throws(() => readPlan(''), /missing restart plan/);
const encoded = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
assert.throws(() => readPlan(encoded({ hostPid: 2, mainPid: 2, executable: process.execPath })), /invalid desktop pid/);
assert.throws(() => readPlan(encoded({ hostPid: 2, mainPid: 3, executable: 'C:/definitely/missing/app.exe' })), /executable is missing/);
const parsed = readPlan(encoded({ hostPid: 2, mainPid: 3, executable: process.execPath }));
assert.deepEqual(parsed, { hostPid: 2, mainPid: 3, executable: process.execPath });

const clean = relaunchEnvironment({
  PATH: 'path',
  DSH_HOME: 'keep-home',
  DSH_NODE_EXECUTABLE: 'D:/app.exe',
  DSH_WEB_URL: 'http://127.0.0.1:1',
  DSH_PROFILE: 'desktop',
  ELECTRON_RUN_AS_NODE: '1',
});
assert.equal(clean.PATH, 'path');
assert.equal(clean.DSH_HOME, 'keep-home');
assert.equal(clean.DSH_NODE_EXECUTABLE, undefined);
assert.equal(clean.DSH_WEB_URL, undefined);
assert.equal(clean.DSH_PROFILE, undefined);
assert.equal(clean.ELECTRON_RUN_AS_NODE, undefined);

const baseEnv = { ELECTRON_RUN_AS_NODE: '1' };
const plan = desktopRestartPlan({ env: baseEnv, pid: 1200, ppid: 1100, isElectron: true, fileExists: () => true });
assert.equal(plan.hostPid, 1200);
assert.equal(plan.mainPid, 1100);
assert.equal(plan.executable, process.execPath);
assert.equal(plan.cwd, dirname(process.execPath));
assert.equal(Object.isFrozen(plan), true);
// DSH exposes DSH_NODE_EXECUTABLE to shell tools, but the Host process itself
// receives the Electron executable as process.execPath. The fallback is what
// makes restart available in the real Desktop Host.
assert.equal(plan.executable, process.execPath);
assert.equal(desktopRestartPlan({ env: { DSH_NODE_EXECUTABLE: process.execPath }, pid: 1200, ppid: 1100, isElectron: true, fileExists: () => true })?.executable, process.execPath);
// Do not let an inherited shell variable point the restart at another binary.
assert.equal(desktopRestartPlan({ env: { DSH_NODE_EXECUTABLE: 'C:/other/node.exe' }, pid: 1200, ppid: 1100, isElectron: true, fileExists: () => true }), null);
// A plain Node/web Host has no Electron runtime and cannot relaunch Desktop.
assert.equal(desktopRestartPlan({ env: baseEnv, pid: 1200, ppid: 1100, isElectron: false, fileExists: () => true }), null);
assert.equal(desktopRestartPlan({ env: baseEnv, pid: 1200, ppid: 1200, isElectron: true, fileExists: () => true }), null);
assert.equal(desktopRestartPlan({ env: baseEnv, pid: 1200, ppid: 1100, isElectron: true, fileExists: () => false }), null);

const fakeChild = () => {
  const child = new EventEmitter();
  child.unrefCalled = false;
  child.killCalled = false;
  child.unref = () => { child.unrefCalled = true; };
  child.kill = () => { child.killCalled = true; };
  return child;
};

let launched = null;
const okChild = fakeChild();
const ok = await launchDesktopRestart(plan, {
  execPath: 'C:/electron.exe',
  spawn: (file, args, options) => {
    launched = { file, args, options, child: okChild };
    process.nextTick(() => okChild.emit('spawn'));
    return okChild;
  },
  env: { DSH_NODE_EXECUTABLE: 'D:/app.exe' },
});
assert.deepEqual(ok, { ok: true, restarting: true });
assert.equal(launched.file, 'C:/electron.exe');
assert.match(launched.args[0], /restart-helper\.js$/);
assert.equal(JSON.parse(Buffer.from(launched.args[1], 'base64').toString('utf8')).mainPid, 1100);
assert.equal(launched.options.detached, true);
assert.equal(launched.options.stdio, 'ignore');
assert.equal(launched.options.windowsHide, true);
assert.equal(launched.options.env.ELECTRON_RUN_AS_NODE, '1');
assert.equal(okChild.unrefCalled, true);

// Once the helper has spawned, the timed fallback must never kill it while
// the old app is still taking a moment to exit.
const slowExitChild = fakeChild();
const launchedSlowExit = await launchDesktopRestart(plan, {
  spawn: () => {
    process.nextTick(() => slowExitChild.emit('spawn'));
    return slowExitChild;
  },
  spawnTimeoutMs: 30,
});
assert.equal(launchedSlowExit.ok, true);
await new Promise((resolve) => setTimeout(resolve, 80));
assert.equal(slowExitChild.killCalled, false);

const errChild = fakeChild();
const failed = await launchDesktopRestart(plan, {
  spawn: () => {
    process.nextTick(() => errChild.emit('error', new Error('boom')));
    return errChild;
  },
});
assert.equal(failed.ok, false);
assert.match(failed.error, /boom/);

const thrown = await launchDesktopRestart(plan, {
  spawn: () => { throw new Error('denied'); },
});
assert.equal(thrown.ok, false);
assert.match(thrown.error, /denied/);

const missing = await launchDesktopRestart(null, {});
assert.equal(missing.ok, false);

// The timeout must report failure rather than claiming DSH is restarting.
const stalledChild = fakeChild();
const keepAlive = setTimeout(() => {}, 2_000);
try {
  const stalled = await launchDesktopRestart(plan, {
    spawn: () => stalledChild,
    spawnTimeoutMs: 30,
  });
  assert.equal(stalled.ok, false);
  assert.match(stalled.error, /超时/);
  assert.equal(stalledChild.killCalled, true);
} finally {
  clearTimeout(keepAlive);
}

console.log(`OK: restart helper and launch checks passed (${self ? 'desktop only' : ''})`);
