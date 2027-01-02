// Regression coverage for the maintenance-action result contract:
// repair (bundle and per-entry), install-deps and uninstall. Every case uses a
// fresh temporary DSH_HOME / DSH_PROFILE_DIR and an in-memory fake manager;
// the real profile is never touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (name) => import(pathToFileURL(path.join(root, 'lib', `${name}.js`)).href);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-updater-review-actions-'));
for (const key of ['DSH_HOME', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) {
  process.env[key] = path.join(tmp, key);
  fs.mkdirSync(process.env[key], { recursive: true });
}
let serial = 0;
function fresh(label = 'fixture') {
  const dir = path.join(tmp, `${String(++serial).padStart(2, '0')}-${label}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.DSH_PROFILE_DIR = dir;
  return dir;
}
fresh('bootstrap');
globalThis.fetch = async () => {
  throw new Error('offline');
};

const { report, resetReport } = await load('report');
const { runAction } = await load('run-action');
const { hostChangeOutcome, changeApplied, normalizeHostResult } = await load('results');
const { manifestCache } = await load('manifests');
const { packagesInUse } = await load('locks');

let checks = 0;
function check(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks += 1;
}

const name = 'review-actions-alpha';
const from = '1.0.0';
const applied = { application: 'applied' };
const restart = { application: 'restart-required' };
const bundle = { name, version: from, update: 'registry', source: '', rows: [{ entryId: 'unit' }] };
const listed = () => ({ status: 'listed', versions: [{ version: from }] });
const row = (deps) => ({
  name,
  from,
  to: from,
  status: 'available',
  deps: deps ?? { installable: [], missing: [] },
});
function manager(extra = {}) {
  return {
    listBundles: async () => [bundle],
    listPlugins: async () => [],
    listVersions: async () => listed(),
    updateBundle: async () => applied,
    installBundle: async () => applied,
    removeBundle: async () => applied,
    setBundleEnabled: async () => applied,
    setPluginEnabled: async () => applied,
    ...extra,
  };
}
function env(m) {
  return {
    ctx: { get: () => m },
    activation: { drainPendingWork() {} },
  };
}
function prepare(label, deps) {
  const profile = fresh(label);
  resetReport('review-actions');
  report.running = false;
  report.sync = null;
  report.accountSync = null;
  report.upgradeAll = null;
  report.plugins = [row(deps)];
  report.counts.checked = report.plugins.length;
  manifestCache.clear();
  return profile;
}
function packageDir(profile, id) {
  return path.join(profile, 'node_modules', ...id.split('/'));
}
function installPackage(profile, id, version, extra = {}) {
  const dir = packageDir(profile, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: id, version, main: 'index.js', ...extra }));
  fs.writeFileSync(path.join(dir, 'index.js'), `export const version = ${JSON.stringify(version)};\n`);
}
function writePeerManifest(profile, peers) {
  installPackage(profile, name, from, { peerDependencies: peers });
}

// The Host's non-success verdicts, plus malformed / thrown answers. Each one
// must fail the action with a reason that names the step and the cause.
const FAILURES = [
  ['failed', () => ({ application: 'failed' }), '宿主报告未完成', 'failed'],
  ['failed-detail', () => ({ application: 'failed', error: { message: 'fixture refused' } }), 'fixture refused', 'failed'],
  ['cancelled', () => ({ application: 'cancelled' }), '被宿主取消', 'cancelled'],
  ['overridden', () => ({ application: 'overridden' }), '被更高优先级配置覆盖', 'overridden'],
  ['unknown-empty', () => ({}), '没有返回可确认的结果', null],
  ['unknown-enum', () => ({ application: 'weird' }), '没有返回可确认的结果', 'weird'],
  ['unknown-string', () => 'applied', '没有返回可确认的结果', null],
  ['throw', () => { throw new Error('fixture boom'); }, 'fixture boom', null],
];
const STATE_AND_REMEDY = ['处于停用状态', '手动启用', '再次点击修复'];

try {
  // ---------------------------------------------------------------- helper --
  {
    const okOutcome = hostChangeOutcome(applied, '停用插件 x');
    equal(okOutcome.ok, true, 'applied is a success');
    equal(okOutcome.application, 'applied', 'application reported');
    equal(okOutcome.error, null, 'no error for an applied change');
    equal(hostChangeOutcome(restart, '重新启用插件 x').ok, true, 'restart-required is a success');
    equal(hostChangeOutcome({ result: applied }, 'x').ok, true, 'wrapped ChangeResult is accepted');
    equal(changeApplied(applied), true, 'changeApplied(applied) unchanged');
    equal(changeApplied(restart), true, 'changeApplied(restart-required) unchanged');
    equal(changeApplied({ application: 'overridden' }), false, 'overridden is not applied');
    equal(changeApplied({ application: 'cancelled' }), false, 'cancelled is not applied');
    equal(changeApplied({}), false, 'an empty result is not applied');
    for (const [label, makeResponse, needle, expectedApplication] of FAILURES) {
      // A thrown manager call never reaches the helper; the actions catch it
      // (covered below).
      if (label === 'throw') continue;
      const outcome = hostChangeOutcome(makeResponse(), '停用插件 x');
      equal(outcome.ok, false, `${label}: helper must fail`);
      check(typeof outcome.error === 'string' && outcome.error.includes(needle), `${label}: helper error names ${needle} (${outcome.error})`);
      equal(outcome.application ?? null, expectedApplication, `${label}: application reported as-is`);
    }
    const flagged = hostChangeOutcome({ application: 'applied', error: { message: 'host-refused' } }, '安装依赖 a');
    equal(flagged.ok, false, 'applied with an error is not a success');
    check(flagged.error.includes('host-refused'), 'applied-with-error keeps the reason');
    const verdict = normalizeHostResult({ application: 'overridden' });
    equal(verdict.failed, false, 'normalizeHostResult keeps its overridden verdict (not failed, not applied)');
    equal('ok' in verdict, false, 'normalizeHostResult never fabricates an ok field');
    equal(packagesInUse(), false, 'no lock is held by the helper');
  }

  // ------------------------------------------------------- repair: bundle --
  {
    prepare('repair-bundle-applied');
    const calls = [];
    const m = manager({
      setBundleEnabled: async (id, on) => {
        calls.push([id, on]);
        return applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, true, 'bundle repair reports ok');
    equal(result.status, 'remounted', 'bundle repair status');
    equal(result.application, 'applied', 'bundle repair application');
    equal(result.enabledBefore, null, 'unknown original enabled state is recorded as null');
    equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), 'bundle is disabled then re-enabled in order');
    equal(packagesInUse(), false, 'lock released after bundle repair');
  }
  {
    prepare('repair-bundle-restart');
    const calls = [];
    const m = manager({
      listBundles: async () => [{ ...bundle, enabled: true }],
      setBundleEnabled: async (id, on) => {
        calls.push([id, on]);
        return on ? restart : applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, true, 'restart-required re-enable is a success');
    equal(result.status, 'remounted', 'bundle repair status with restart');
    equal(result.application, 'restart-required', 'restart-required reported');
    equal(result.enabledBefore, true, 'original enabled state recorded');
    equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), 'toggle order');
  }
  for (const [label, makeResponse, needle, expectedApplication] of FAILURES) {
    prepare(`repair-bundle-enable-${label}`);
    const calls = [];
    const m = manager({
      setBundleEnabled: async (id, on) => {
        calls.push([id, on]);
        return on ? makeResponse() : applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result?.ok, false, `${label}: repair fails when re-enable fails`);
    equal(result?.status, 'repair-failed', `${label}: repair-failed status`);
    equal(result?.application ?? null, expectedApplication, `${label}: application reported as-is`);
    check(typeof result?.error === 'string' && result.error.includes(needle), `${label}: error carries the reason (${result?.error})`);
    for (const part of STATE_AND_REMEDY) {
      check(result.error.includes(part), `${label}: error states the current state/remedy (${part}) (${result.error})`);
    }
    equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), `${label}: enable is still attempted after the disable`);
    equal(packagesInUse(), false, `${label}: lock released`);
  }
  {
    prepare('repair-bundle-disable-failed');
    const calls = [];
    const m = manager({
      setBundleEnabled: async (id, on) => {
        calls.push([id, on]);
        return on ? applied : { application: 'failed', error: { message: 'fixture disable refused' } };
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, false, 'repair fails when the disable is refused');
    equal(result.status, 'repair-failed', 'status when disable fails');
    equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), 'enable is still attempted after a refused disable');
    check(result.error.includes('fixture disable refused'), 'disable reason is reported');
    check(result.error.includes('停用未成功，无法确认扩展已重新挂载'), 'error explains the remount cannot be confirmed');
    check(result.error.includes('再次点击修复'), 'error offers a remedy');
    equal(packagesInUse(), false, 'lock released after refused disable');
  }
  {
    prepare('repair-bundle-both-throw');
    const m = manager({
      setBundleEnabled: async () => {
        throw new Error('fixture toggle boom');
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, false, 'thrown disable/enable fails the repair');
    equal(result.status, 'repair-failed', 'status for thrown toggles');
    check(result.error.includes('停用插件') && result.error.includes('重新启用插件'), 'error names both steps');
    check(result.error.includes('fixture toggle boom'), 'error carries the exception message');
    check(result.error.includes('确认该插件的启用状态'), 'error offers a remedy');
    equal(packagesInUse(), false, 'lock released after thrown toggles');
  }
  {
    prepare('repair-list-throws');
    let toggles = 0;
    const m = manager({
      listPlugins: async () => {
        throw new Error('fixture list boom');
      },
      setBundleEnabled: async () => {
        toggles += 1;
        return applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, false, 'failing to read live entries fails the repair');
    equal(result.status, 'repair-failed', 'status when listPlugins throws');
    check(result.error.includes('无法读取扩展的运行状态') && result.error.includes('fixture list boom'), 'error explains the unreadable state');
    equal(toggles, 0, 'no toggle is attempted when the live state cannot be read');
    equal(packagesInUse(), false, 'lock released when listPlugins throws');
  }
  {
    prepare('repair-unsupported');
    const m = manager({
      listPlugins: async () => {
        throw new Error('must not be called');
      },
    });
    delete m.setBundleEnabled;
    delete m.setPluginEnabled;
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, false, 'repair is refused when no remount API exists');
    equal(result.status, 'unsupported', 'repair reports unsupported');
    check(typeof result.error === 'string' && result.error.length > 0, 'unsupported carries an explanation');
  }
  {
    prepare('repair-fallback-bundle');
    const calls = [];
    const m = manager({
      listPlugins: async () => [{ entryId: 'unit', fiberPhase: 'failed' }],
      setBundleEnabled: async (id, on) => {
        calls.push([id, on]);
        return applied;
      },
    });
    delete m.setPluginEnabled;
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, false, `a bundle remount over a still-failed entry must fail: ${JSON.stringify(result)}`);
    equal(result.status, 'repair-failed', 'fallback failure status');
    equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), 'fallback toggles the bundle in order');
    equal(result.runtime?.failed, 1, 'fallback returns the refreshed failing runtime');
    check(Array.isArray(result.warnings) && /刷新后仍有 1 个扩展处于失败状态/.test(result.warnings[0]), 'fallback keeps the failure reason');
    check(result.error.includes('刷新后仍有 1 个扩展处于失败状态') && result.error.includes('再次点击修复'), 'fallback error states the reason and remedy');
    equal(report.plugins[0]?.runtime?.failed, 1, 'fallback keeps the refreshed failing runtime on the report row');
  }

  // -------------------------------------------------------- repair: entry --
  {
    prepare('repair-entry-applied');
    const calls = [];
    let broken = true;
    const m = manager({
      listPlugins: async () => (broken ? [{ entryId: 'unit', enabled: true, fiberPhase: 'failed' }] : []),
      setPluginEnabled: async (id, on) => {
        calls.push([id, on]);
        if (on) broken = false;
        return on ? restart : applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, true, 'entry repair reports ok');
    equal(result.status, 'repaired', 'entry repair status');
    equal(JSON.stringify(calls), JSON.stringify([['unit', false], ['unit', true]]), 'entry is disabled then re-enabled in order');
    equal(result.rows.length, 1, 'one row per repaired entry');
    equal(result.rows[0].entryId, 'unit', 'row names the entry');
    equal(result.rows[0].ok, true, 'row reports ok');
    equal(result.rows[0].error, null, 'row has no error');
    equal(result.rows[0].application, 'restart-required', 'row carries the re-enable application');
    equal(result.rows[0].enabledBefore, true, 'row records the original enabled state');
    equal(packagesInUse(), false, 'lock released after entry repair');
  }
  for (const [label, makeResponse, needle, expectedApplication] of FAILURES) {
    prepare(`repair-entry-enable-${label}`);
    const calls = [];
    const m = manager({
      listPlugins: async () => (calls.some((call) => call[1] === true) ? [] : [{ entryId: 'unit', enabled: false, fiberPhase: 'failed' }]),
      setPluginEnabled: async (id, on) => {
        calls.push([id, on]);
        return on ? makeResponse() : applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result?.ok, false, `${label}: entry repair fails when re-enable fails`);
    equal(result?.status, 'repair-failed', `${label}: entry repair-failed status`);
    equal(result?.failed, 1, `${label}: failed count reported`);
    equal(JSON.stringify(result?.counts ?? null), JSON.stringify({ total: 1, applied: 0, failed: 1 }), `${label}: counts are exact`);
    equal(result?.rows?.length, 1, `${label}: one row per entry`);
    equal(result?.rows?.[0]?.entryId, 'unit', `${label}: row entryId`);
    equal(result?.rows?.[0]?.ok, false, `${label}: row reports failure`);
    equal(result?.rows?.[0]?.application ?? null, expectedApplication, `${label}: row application reported as-is`);
    equal(result?.rows?.[0]?.enabledBefore, false, `${label}: row records the original enabled state`);
    for (const part of STATE_AND_REMEDY) {
      check(result.rows[0].error.includes(part), `${label}: row error states the current state/remedy (${part}) (${result.rows[0].error})`);
    }
    check(result.rows[0].error.includes(needle), `${label}: row error carries the reason (${result.rows[0].error})`);
    check(result.error.includes('1/1') && result.error.includes('unit'), `${label}: top-level error summarises the failure (${result.error})`);
    equal(JSON.stringify(calls), JSON.stringify([['unit', false], ['unit', true]]), `${label}: enable is still attempted after the disable`);
    equal(packagesInUse(), false, `${label}: lock released`);
  }
  {
    prepare('repair-entry-disable-failed');
    const calls = [];
    let broken = true;
    const m = manager({
      listPlugins: async () => (broken ? [{ entryId: 'unit', enabled: true, fiberPhase: 'failed' }] : []),
      setPluginEnabled: async (id, on) => {
        calls.push([id, on]);
        if (!on) return { application: 'failed', error: { message: 'fixture disable refused' } };
        broken = false;
        return applied;
      },
    });
    const result = await runAction(env(m), name, 'repair');
    equal(result.ok, false, 'entry repair fails when the disable is refused');
    equal(result.status, 'repair-failed', 'entry repair-failed status when disable fails');
    equal(JSON.stringify(calls), JSON.stringify([['unit', false], ['unit', true]]), 'enable is still attempted after a refused disable');
    equal(result.rows[0].ok, false, 'row reports the failure');
    check(result.rows[0].error.includes('fixture disable refused'), 'row carries the disable reason');
    check(result.rows[0].error.includes('停用未成功，无法确认扩展已重新挂载'), 'row explains the confirmation is missing');
    check(result.rows[0].error.includes('再次点击修复'), 'row offers a remedy');
    equal(packagesInUse(), false, 'lock released after refused disable');
  }

  // ------------------------------------------------------ repair: locking --
  {
    prepare('repair-lock');
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    const calls = [];
    const m = manager({
      setBundleEnabled: async (id, on) => {
        calls.push([id, on]);
        if (!on) {
          entered();
          await gate;
        }
        return applied;
      },
    });
    // Run the second action from a fresh async context (a timer scheduled
    // before the repair starts), the way another request would arrive.
    const second = new Promise((resolve, reject) => {
      setImmediate(() => {
        runAction(env(manager()), name, 'uninstall', { confirm: true }).then(resolve, reject);
      });
    });
    const first = runAction(env(m), name, 'repair');
    await started;
    equal(packagesInUse(), true, 'repair holds the package lock between disable and enable');
    const rejected = await second;
    equal(rejected.ok, false, 'uninstall during a remount is rejected by the package lock');
    check(typeof rejected.error === 'string' && rejected.error.length > 0, 'rejection carries a reason');
    release();
    const result = await first;
    equal(result.ok, true, 'the held repair completes');
    equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), 'disable and enable both ran');
    equal(packagesInUse(), false, 'lock released once the repair finished');
  }

  // ---------------------------------------------------------- install-deps --
  {
    const profile = prepare('deps-installed', { installable: ['dep-a'], missing: ['dep-a'] });
    writePeerManifest(profile, { 'dep-a': '^1.0.0' });
    const installs = [];
    const m = manager({
      installBundle: async (spec) => {
        installs.push(spec);
        if (spec !== 'dep-a') throw new Error(`unexpected install spec ${spec}`);
        installPackage(profile, 'dep-a', '1.0.0');
        return applied;
      },
    });
    const result = await runAction(env(m), name, 'install-deps');
    equal(result.ok, true, 'full dependency success reports ok');
    equal(result.status, 'installed', 'full dependency success status');
    equal(JSON.stringify(result.counts), JSON.stringify({ total: 1, applied: 1, failed: 0 }), 'counts for full success');
    equal(result.rows.length, 1, 'one row per dependency');
    equal(result.rows[0].name, 'dep-a', 'row names the dependency');
    equal(result.rows[0].ok, true, 'row reports ok');
    equal(result.rows[0].error, null, 'row has no error');
    equal(result.rows[0].application, 'applied', 'row carries the application');
    equal(JSON.stringify(result.missing), JSON.stringify([]), 'nothing remains missing');
    equal(installs.join(','), 'dep-a', 'installBundle called with the dependency name');
    equal(JSON.stringify(report.plugins[0].deps.missing), JSON.stringify([]), 'report row drops the installed dependency');
    equal(JSON.stringify(report.plugins[0].deps.installable), JSON.stringify([]), 'report row no longer offers it for install');
    equal(packagesInUse(), false, 'lock released after dependency installs');
  }
  {
    const profile = prepare('deps-partial', { installable: ['dep-a', 'dep-b'], missing: ['dep-a', 'dep-b'] });
    writePeerManifest(profile, { 'dep-a': '^1.0.0', 'dep-b': '^1.0.0' });
    const installs = [];
    const m = manager({
      installBundle: async (spec) => {
        installs.push(spec);
        if (spec === 'dep-a') {
          installPackage(profile, 'dep-a', '1.0.0');
          return applied;
        }
        if (spec === 'dep-b') return { application: 'failed', error: { message: 'fixture dep-b refused' } };
        throw new Error(`unexpected install spec ${spec}`);
      },
    });
    const result = await runAction(env(m), name, 'install-deps');
    equal(result.ok, false, 'partial dependency failure reports ok:false');
    equal(result.status, 'partial', 'partial dependency failure status');
    equal(result.failed, 1, 'failed total reported');
    equal(JSON.stringify(result.counts), JSON.stringify({ total: 2, applied: 1, failed: 1 }), 'partial counts are exact');
    equal(result.rows.length, 2, 'a row per attempted dependency');
    const a = result.rows.find((item) => item.name === 'dep-a');
    const b = result.rows.find((item) => item.name === 'dep-b');
    check(a && a.ok === true && a.error === null && a.application === 'applied', 'successful dependency row is clean');
    check(b && b.ok === false && b.application === 'failed' && b.error.includes('fixture dep-b refused'), 'failed dependency row explains why');
    equal(JSON.stringify(result.missing), JSON.stringify(['dep-b']), 'only the failed dependency remains missing');
    check(result.error.includes('1/2') && result.error.includes('dep-b'), 'top-level error summarises the failures');
    equal(installs.join(','), 'dep-a,dep-b', 'all installable dependencies were attempted in order');
    equal(JSON.stringify(report.plugins[0].deps.missing), JSON.stringify(['dep-b']), 'report row keeps the still-missing dependency');
    equal(JSON.stringify(report.plugins[0].deps.installable), JSON.stringify(['dep-b']), 'report row keeps it installable');
    equal(packagesInUse(), false, 'lock released after partial dependency installs');
  }
  {
    prepare('deps-partial-cancel', { installable: ['dep-a', 'dep-b'], missing: ['dep-a', 'dep-b'] });
    const m = manager({
      installBundle: async (spec) => (spec === 'dep-a' ? applied : { application: 'cancelled' }),
    });
    const result = await runAction(env(m), name, 'install-deps');
    equal(result.ok, false, 'cancelled dependency fails the install');
    equal(result.status, 'partial', 'one installed plus one cancelled is partial');
    equal(result.failed, 1, 'cancelled dependency counted as failed');
    check(result.rows.find((item) => item.name === 'dep-b').error.includes('被宿主取消'), 'cancelled dependency row explains cancellation');
    equal(JSON.stringify(result.missing), JSON.stringify(['dep-b']), 'cancelled dependency remains missing');
  }
  for (const [label, makeResponse, needle, expectedApplication] of FAILURES) {
    prepare(`deps-fail-${label}`, { installable: ['fixture-dep'], missing: ['fixture-dep'] });
    const installs = [];
    const m = manager({
      installBundle: async (spec) => {
        installs.push(spec);
        return makeResponse();
      },
    });
    const result = await runAction(env(m), name, 'install-deps');
    equal(result?.ok, false, `${label}: failed dependency install reports ok:false`);
    equal(result?.status, 'install-failed', `${label}: failed dependency install status`);
    equal(result?.failed, 1, `${label}: failed total`);
    equal(JSON.stringify(result?.counts ?? null), JSON.stringify({ total: 1, applied: 0, failed: 1 }), `${label}: counts are exact`);
    equal(result?.rows?.length, 1, `${label}: one row per dependency`);
    equal(result?.rows?.[0]?.name, 'fixture-dep', `${label}: row names the dependency`);
    equal(result?.rows?.[0]?.ok, false, `${label}: row reports failure`);
    equal(result?.rows?.[0]?.application ?? null, expectedApplication, `${label}: row application reported as-is`);
    check(result.rows[0].error.includes(needle), `${label}: row error carries the reason (${result.rows[0].error})`);
    check(result.error.includes('1/1') && result.error.includes('fixture-dep'), `${label}: top-level error summarises the failure`);
    equal(JSON.stringify(result.missing), JSON.stringify(['fixture-dep']), `${label}: failed dependency remains missing`);
    equal(installs.join(','), 'fixture-dep', `${label}: installBundle called once`);
    equal(packagesInUse(), false, `${label}: lock released after failed dependency install`);
  }
  {
    prepare('deps-none', { installable: [], missing: ['fixture-dep'] });
    let calls = 0;
    const m = manager({
      installBundle: async () => {
        calls += 1;
        return applied;
      },
    });
    const result = await runAction(env(m), name, 'install-deps');
    equal(result.ok, true, 'nothing-installable is a clean no-op');
    equal(result.status, 'not-installable', 'nothing-installable status');
    equal(calls, 0, 'installBundle is not called when nothing is installable');
    equal(JSON.stringify(result.missing), JSON.stringify(['fixture-dep']), 'missing dependency still reported');
  }

  // -------------------------------------------------------------- uninstall --
  {
    prepare('uninstall-applied');
    report.plugins = [row(), { ...row(), name: 'other-plugin' }];
    report.counts.checked = 2;
    report.installSeq = 0;
    const removed = [];
    const m = manager({
      removeBundle: async (id) => {
        removed.push(id);
        return applied;
      },
    });
    const result = await runAction(env(m), name, 'uninstall', { confirm: true });
    equal(result.ok, true, 'applied uninstall reports ok');
    equal(result.status, 'uninstalled', 'applied uninstall status');
    equal(result.application, 'applied', 'applied uninstall application');
    equal(removed.join(','), name, 'removeBundle called once for the plugin');
    equal(report.plugins.length, 1, 'the removed row is dropped from the report');
    equal(report.plugins[0].name, 'other-plugin', 'other rows survive');
    equal(report.counts.checked, 1, 'checked count decremented');
    equal(report.installSeq, 1, 'installSeq advanced so the panel reloads');
    equal(packagesInUse(), false, 'lock released after uninstall');
  }
  {
    prepare('uninstall-restart');
    report.installSeq = 0;
    const m = manager({ removeBundle: async () => restart });
    const result = await runAction(env(m), name, 'uninstall', { confirm: true });
    equal(result.ok, true, 'restart-required uninstall reports ok');
    equal(result.status, 'uninstalled', 'restart-required uninstall status');
    equal(result.application, 'restart-required', 'restart-required application reported');
    equal(report.plugins.length, 0, 'the removed row is dropped for restart-required too');
    equal(report.counts.checked, 0, 'checked count decremented');
    equal(report.installSeq, 1, 'installSeq advanced');
  }
  for (const [label, makeResponse, needle, expectedApplication] of FAILURES) {
    prepare(`uninstall-fail-${label}`);
    report.plugins = [row(), { ...row(), name: 'other-plugin' }];
    report.counts.checked = 2;
    report.installSeq = 7;
    const calls = [];
    const m = manager({
      removeBundle: async (id) => {
        calls.push(id);
        return makeResponse();
      },
    });
    const result = await runAction(env(m), name, 'uninstall', { confirm: true });
    equal(result?.ok, false, `${label}: failed uninstall reports ok:false`);
    equal(result?.status, 'uninstall-failed', `${label}: failed uninstall status`);
    equal(result?.application ?? null, expectedApplication, `${label}: application reported as-is`);
    check(typeof result?.error === 'string' && result.error.includes(needle), `${label}: error carries the reason (${result?.error})`);
    equal(calls.join(','), name, `${label}: removeBundle attempted once`);
    equal(report.plugins.length, 2, `${label}: a failed uninstall keeps the row`);
    check(report.plugins.some((item) => item.name === name), `${label}: the named row survives`);
    equal(report.counts.checked, 2, `${label}: checked count untouched`);
    equal(report.installSeq, 7, `${label}: installSeq untouched`);
    equal(packagesInUse(), false, `${label}: lock released after failed uninstall`);
  }

  console.log(`PASS review-actions: ${checks} checks`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
