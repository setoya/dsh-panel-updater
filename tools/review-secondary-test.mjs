// Regression coverage for the 1.2.6 secondary review fixes:
// repair verification, dependency verification, empty snapshot completeness,
// completed-report export, cross-activation queue wake-up and exact release
// asset selection. Uses temporary DSH_HOME / DSH_PROFILE_DIR fixtures only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (name, suffix = '') =>
  import(pathToFileURL(path.join(root, 'lib', `${name}.js`)).href + suffix);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-updater-review-secondary-'));
for (const key of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) {
  process.env[key] = path.join(tmp, key);
  fs.mkdirSync(process.env[key], { recursive: true });
}
globalThis.fetch = async () => {
  throw new Error('offline fixture');
};

const { report, resetReport } = await load('report');
const { runAction } = await load('run-action');
const { createActivation } = await load('activation');
const { manifestCache, versionFromTag } = await load('manifests');
const { writeSettings } = await load('settings');
const { saveAccountSnapshot } = await load('account');
const { accountSnapshotFile } = await load('paths');
const { buildExportDocument, exportReadinessError } = await load('transfer');
const { pickReleaseAsset, fetchGithubReleaseAsset, installGithubRelease } = await load('release');
const { installRoutes } = await load('routes');
const { EXPORT_PATH } = await load('constants');
const locks = await load('locks');

let checks = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks += 1;
}

const name = 'secondary-fixture';
const older = '1.0.0';
const applied = { application: 'applied' };
const bundle = {
  name,
  availability: 'profile',
  source: '',
  version: older,
  update: 'registry',
  enabled: true,
  rows: [{ entryId: 'unit' }],
};
const row = (deps = { missing: [], installable: [] }) => ({
  name,
  from: older,
  to: older,
  status: 'available',
  source: 'registry',
  spec: name,
  remote: null,
  category: 'tools',
  enabled: true,
  deps,
});
const manager = (extra = {}) => ({
  listBundles: async () => [bundle],
  listIndexes: () => [],
  listPlugins: async () => [],
  listVersions: async () => ({ status: 'listed', versions: [{ version: older }] }),
  updateBundle: async () => applied,
  installBundle: async () => applied,
  removeBundle: async () => applied,
  setBundleEnabled: async () => applied,
  setPluginEnabled: async () => applied,
  ...extra,
});
const env = (m, activation = { drainPendingWork() {} }) => ({ ctx: { get: () => m }, activation });
function installPkg(profile, pkgName, version, extras = {}) {
  const dir = path.join(profile, 'node_modules', ...pkgName.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: pkgName, version, ...extras }));
}

let profileSeq = 0;
function prepare(label, options = {}) {
  const base = path.join(tmp, `${String(++profileSeq).padStart(2, '0')}-${label}`);
  const profile = path.join(base, 'profile');
  const home = path.join(base, 'home');
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  process.env.DSH_PROFILE_DIR = profile;
  process.env.DSH_HOME = home;
  manifestCache.clear();
  resetReport('secondary-review');
  Object.assign(report, {
    running: false,
    startedAt: Date.now(),
    finishedAt: Date.now(),
    sync: null,
    upgradeAll: null,
    accountSync: null,
    lastRunFailed: false,
    errors: [],
  });
  report.plugins = [row(options.deps)];
  report.counts.checked = 1;
  writeSettings({ autoUpdate: true, autoCheck: true });
  if (options.manifest !== false) installPkg(profile, name, older, options.extras);
  return profile;
}

const failures = [];
async function test(label, run) {
  try {
    await run();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures.push({ label, error });
    console.error(`FAIL ${label}: ${error?.stack || error}`);
  }
}

await test('repair: still failed runtime is not reported as a successful repair', async () => {
  prepare('repair-still-failed');
  let toggles = 0;
  const m = manager({
    listPlugins: async () => [{ entryId: 'unit', fiberPhase: 'failed', enabled: true }],
    setPluginEnabled: async () => {
      toggles += 1;
      return applied;
    },
    setBundleEnabled: async () => {
      throw new Error('the bundle path must not run while the entry API is available');
    },
  });
  const result = await runAction(env(m), name, 'repair');
  equal(toggles, 2, 'repair should still try both entry toggles');
  equal(result.ok, false, 'a still-failed entry must not claim success');
  equal(result.status, 'repair-failed', 'status should be repair-failed');
  equal(result.rows?.[0]?.ok, false, 'the affected row must be marked failed');
  ok(/刷新后仍有 1 个扩展处于失败状态/.test(String(result.rows?.[0]?.error)), 'row should explain the runtime failure');
  ok(Array.isArray(result.warnings) && result.warnings.length > 0, 'warnings should preserve the runtime verdict');
  equal(report.plugins[0]?.runtime?.failed, 1, 'the refreshed failing runtime must be preserved on the report row');
  ok(!locks.packagesInUse(), 'the repair lease must be released');
});

await test('repair: a recovered runtime still reports success', async () => {
  prepare('repair-recovered');
  let broken = true;
  const calls = [];
  const m = manager({
    listPlugins: async () =>
      broken ? [{ entryId: 'unit', fiberPhase: 'failed', enabled: true }] : [{ entryId: 'unit', fiberPhase: 'active', enabled: true }],
    setPluginEnabled: async (entryId, enabled) => {
      calls.push([entryId, enabled]);
      if (enabled) broken = false;
      return applied;
    },
  });
  const result = await runAction(env(m), name, 'repair');
  equal(result.ok, true, 'a healthy refreshed runtime should keep success');
  equal(result.status, 'repaired', 'status should stay repaired');
  equal(result.rows?.[0]?.ok, true, 'the repaired row should be successful');
  equal(report.plugins[0]?.runtime?.failed, 0, 'the refreshed runtime should show no failures');
  equal(JSON.stringify(calls), JSON.stringify([['unit', false], ['unit', true]]), 'entry toggles should be disable then enable');
});

await test('repair: an enabled entry that never loads is not reported as repaired', async () => {
  prepare('repair-still-unloaded');
  const m = manager({
    listPlugins: async () => [{ entryId: 'unit', fiberPhase: 'pending', enabled: true }],
  });
  const result = await runAction(env(m), name, 'repair');
  equal(result.ok, false, 'an enabled but unloaded entry must fail the post-repair check');
  equal(result.status, 'repair-failed', 'status should be repair-failed');
  ok(/未加载或处于停用状态/.test(String(result.error)), 'error should mention the unloaded entry');
  ok(Array.isArray(result.warnings) && result.warnings.length > 0, 'warnings should carry the unloaded verdict');
});

await test('repair: a failed runtime refresh cannot claim success', async () => {
  prepare('repair-refresh-failed');
  let bundleCalls = 0;
  const m = manager({
    listPlugins: async () => [],
    listBundles: async () => {
      bundleCalls += 1;
      if (bundleCalls === 1) return [bundle];
      throw new Error('fixture listBundles broke');
    },
  });
  const result = await runAction(env(m), name, 'repair');
  equal(bundleCalls, 2, 'runAction lists once and the repair refresh lists once');
  equal(result.ok, false, 'an unreadable refresh must not claim success');
  equal(result.status, 'repair-failed', 'status should be repair-failed');
  ok(/无法确认插件/.test(String(result.error)) && /fixture listBundles broke/.test(String(result.error)), 'error should explain the refresh failure');
  ok(Array.isArray(result.warnings) && /刷新插件运行状态失败/.test(String(result.warnings[0])), 'warnings should preserve the refresh failure');
  equal(result.runtime, null, 'no runtime snapshot is available when the refresh failed');
});

await test('repair: a bundle that refreshes as disabled is not reported as remounted', async () => {
  prepare('repair-refresh-disabled');
  let bundleCalls = 0;
  const m = manager({
    listPlugins: async () => [],
    listBundles: async () => {
      bundleCalls += 1;
      return bundleCalls === 1 ? [bundle] : [{ ...bundle, enabled: false }];
    },
  });
  const result = await runAction(env(m), name, 'repair');
  equal(result.ok, false, 'a still-disabled bundle must fail the post-repair check');
  ok(/仍处于停用状态/.test(String(result.error)), 'error should mention the disabled bundle');
});

await test('repair: a bundle-only remount over a still-failed entry must fail', async () => {
  prepare('repair-bundle-only-failed');
  const calls = [];
  const m = manager({
    listPlugins: async () => [{ entryId: 'unit', fiberPhase: 'failed', enabled: true }],
    setBundleEnabled: async (id, on) => {
      calls.push([id, on]);
      return applied;
    },
  });
  delete m.setPluginEnabled;
  const result = await runAction(env(m), name, 'repair');
  equal(result.ok, false, 'a still-failed entry after a bundle-only remount must not claim success');
  equal(result.status, 'repair-failed', 'the fallback failure status');
  equal(JSON.stringify(calls), JSON.stringify([[name, false], [name, true]]), 'the bundle is still toggled in order');
  ok(Array.isArray(result.warnings) && /刷新后仍有 1 个扩展处于失败状态/.test(result.warnings[0]), 'the unresolved entry failure must be surfaced as a warning');
  equal(result.runtime?.failed, 1, 'the refreshed failing runtime should be returned');
  ok(/刷新后仍有 1 个扩展处于失败状态/.test(String(result.error)) && /再次点击修复/.test(String(result.error)), 'error should state the reason and remedy');
  equal(report.plugins[0]?.runtime?.failed, 1, 'the refreshed failing runtime should be preserved on the report row');
});

await test('install-deps: applied host calls with a dependency still missing are not successful', async () => {
  const dep = 'fixture-unavailable-peer';
  const profile = prepare('deps-still-missing', {
    deps: { missing: [dep], installable: [dep] },
    extras: { peerDependencies: { [dep]: '^2.0.0' } },
  });
  let calls = 0;
  const m = manager({
    installBundle: async () => {
      calls += 1;
      return applied;
    },
  });
  const result = await runAction(env(m), name, 'install-deps');
  equal(calls, 1, 'the installable dependency should be attempted once');
  equal(result.ok, false, 'missing dependency after an applied call must not report success');
  equal(result.status, 'incomplete', 'status should be incomplete');
  equal(result.failed, 0, 'no host call failed; the remaining dependency is the problem');
  ok(Array.isArray(result.missing) && result.missing.includes(dep), 'the remaining missing dependency must be returned');
  ok(/依赖安装后仍未满足/.test(String(result.error)) && /仍缺少/.test(String(result.error)), 'error should explain the remaining dependency');
  ok(report.plugins[0]?.deps?.missing?.includes(dep), 'the report row should still advertise the missing dependency');
  equal(fs.existsSync(path.join(profile, 'node_modules', dep, 'package.json')), false, 'the fake host did not install the peer');
});

await test('install-deps: a fully satisfied peer dependency succeeds', async () => {
  const dep = 'fixture-installed-peer';
  const profile = prepare('deps-installed', {
    deps: { missing: [dep], installable: [dep] },
    extras: { peerDependencies: { [dep]: '^2.0.0' } },
  });
  const m = manager({
    installBundle: async (target) => {
      if (target === dep) installPkg(profile, dep, '2.0.0');
      return applied;
    },
  });
  const result = await runAction(env(m), name, 'install-deps');
  equal(result.ok, true, 'a satisfied dependency set should be successful');
  equal(result.status, 'installed', 'status should be installed');
  equal(result.counts?.failed, 0, 'no dependency call failed');
  equal(result.missing?.length, 0, 'no dependency should remain missing');
  equal(report.plugins[0]?.deps?.missing?.length, 0, 'the report row should be refreshed to complete');
});

await test('install-deps: a partial failure keeps the remaining dependency and fails', async () => {
  const first = 'fixture-peer-a';
  const second = 'fixture-peer-b';
  const profile = prepare('deps-partial', {
    deps: { missing: [first, second], installable: [first, second] },
    extras: { peerDependencies: { [first]: '^1.0.0', [second]: '^1.0.0' } },
  });
  const m = manager({
    installBundle: async (target) => {
      if (target === first) {
        installPkg(profile, first, '1.2.0');
        return applied;
      }
      return { application: 'failed', error: { code: 'fixture-denied', message: 'fixture host denied the second install' } };
    },
  });
  const result = await runAction(env(m), name, 'install-deps');
  equal(result.ok, false, 'a partial dependency install must not succeed');
  equal(result.status, 'partial', 'status should be partial');
  equal(result.failed, 1, 'one dependency install failed');
  ok(result.missing?.includes(second) && !result.missing?.includes(first), 'only the failed dependency should remain missing');
  ok(/fixture host denied/.test(String(result.error)) && /仍缺少/.test(String(result.error)), 'error should include both failure and remaining details');
});

await test('install-deps: the no-manifest fallback reports applied and failed results accurately', async () => {
  const dep = 'fixture-manifest-less-peer';
  prepare('deps-no-manifest-applied', {
    manifest: false,
    deps: { missing: [dep], installable: [dep] },
  });
  let result = await runAction(env(manager()), name, 'install-deps');
  equal(result.ok, true, 'without a manifest an applied install with no missing dependency may succeed');
  equal(result.status, 'installed', 'status should be installed');
  equal(result.missing?.length, 0, 'the applied dependency should clear the fallback remaining list');

  prepare('deps-no-manifest-failed', {
    manifest: false,
    deps: { missing: [dep], installable: [dep] },
  });
  result = await runAction(
    env(manager({ installBundle: async () => ({ application: 'failed', error: { code: 'fixture-denied', message: 'fixture host denied the install' } }) })),
    name,
    'install-deps',
  );
  equal(result.ok, false, 'a failed host install must not succeed');
  equal(result.status, 'install-failed', 'status should be install-failed');
  equal(result.failed, 1, 'the failed dependency should be counted');
  ok(result.missing?.includes(dep), 'the failed dependency should remain missing');
});

await test('account snapshot: an unscanned empty report never overwrites the last snapshot', async () => {
  const profile = prepare('account-snapshot');
  report.plugins[0].remote = null;
  const ctx = { get: () => null };
  const first = await saveAccountSnapshot(ctx);
  equal(first.ok, true, 'a completed non-empty report should save');
  const file = accountSnapshotFile(first.key);
  ok(file.startsWith(profile.split(path.sep).slice(0, -1).join(path.sep)) || file.startsWith(tmp), 'snapshot must stay in the temporary area');
  const before = fs.readFileSync(file, 'utf8');
  equal(JSON.parse(before).plugins.length, 1, 'the first snapshot should contain the plugin');

  Object.assign(report, {
    startedAt: null,
    finishedAt: null,
    running: false,
    errors: [],
    plugins: [],
  });
  const preScan = await saveAccountSnapshot(ctx);
  equal(preScan.ok, false, 'the pre-scan empty report must not save');
  ok(/尚未完成|未完成|报告/.test(String(preScan.error)), 'the rejection should explain the missing completion report');
  equal(fs.readFileSync(file, 'utf8'), before, 'the pre-scan attempt must leave the previous snapshot byte-for-byte intact');

  Object.assign(report, {
    startedAt: Date.now(),
    finishedAt: Date.now(),
    running: false,
    errors: [],
    plugins: [],
  });
  const empty = await saveAccountSnapshot(ctx);
  equal(empty.ok, true, 'a genuinely completed empty scan should still be saveable');
  equal(empty.count, 0, 'the completed empty snapshot should have zero plugins');
  equal(JSON.parse(fs.readFileSync(file, 'utf8')).plugins.length, 0, 'the completed empty snapshot should be written');
});

await test('export: incomplete reports are refused while a completed report still exports', async () => {
  prepare('export-document');
  resetReport('scan');
  assert.throws(() => buildExportDocument(), (error) => error?.code === 'EXPORT_INCOMPLETE' && /正在进行中/.test(String(error.message)));
  checks += 1;

  Object.assign(report, {
    running: false,
    startedAt: Date.now(),
    finishedAt: null,
    plugins: [],
    errors: [],
    sync: null,
    upgradeAll: null,
    accountSync: null,
  });
  assert.throws(() => buildExportDocument(), (error) => error?.code === 'EXPORT_INCOMPLETE' && /尚未完成一次插件检查/.test(String(error.message)));
  checks += 1;

  for (const [field, value, pattern] of [
    ['upgradeAll', { running: true }, /批量升级/],
    ['sync', { running: true }, /同步安装/],
    ['accountSync', { running: true }, /账号同步/],
  ]) {
    const clean = { running: false, startedAt: Date.now(), finishedAt: Date.now(), plugins: [row()], errors: [], upgradeAll: null, sync: null, accountSync: null };
    Object.assign(report, clean, { [field]: value });
    assert.throws(() => buildExportDocument(), (error) => error?.code === 'EXPORT_INCOMPLETE' && pattern.test(String(error.message)));
    checks += 1;
  }
  Object.assign(report, { running: false, startedAt: Date.now(), finishedAt: Date.now(), plugins: [row()], errors: [], upgradeAll: null, sync: null, accountSync: null });
  const lease = locks.beginPackages('export-fixture');
  ok(Boolean(lease), 'the fixture should acquire the package lock');
  assert.throws(() => buildExportDocument(), (error) => error?.code === 'EXPORT_INCOMPLETE' && /安装或修复操作/.test(String(error.message)));
  checks += 1;
  locks.endPackages(lease);

  Object.assign(report, { running: false, startedAt: Date.now(), finishedAt: Date.now(), plugins: [], errors: [{ severity: 'error', message: 'fixture scan error' }], upgradeAll: null, sync: null, accountSync: null });
  assert.throws(() => buildExportDocument(), (error) => error?.code === 'EXPORT_INCOMPLETE' && /未成功完成/.test(String(error.message)));
  checks += 1;

  Object.assign(report, { running: false, startedAt: Date.now(), finishedAt: Date.now(), plugins: [row()], errors: [], upgradeAll: null, sync: null, accountSync: null });
  equal(exportReadinessError(), null, 'a completed report should have no readiness error');
  const document = buildExportDocument();
  equal(document.format, 'dsh-updater/sync', 'the export format should stay compatible');
  equal(document.version, 1, 'the export version should stay compatible');
  equal(document.plugins.length, 1, 'the completed export should contain the scanned plugin');
});

await test('export route: an unfinished report answers 409 and a finished report answers 200', async () => {
  prepare('export-route');
  const routes = new Map();
  const host = {
    effect(run) {
      run();
    },
    webServer: {
      register({ path: routePath, handler }) {
        routes.set(routePath, handler);
        return () => {};
      },
    },
  };
  const gate = {
    get(service) {
      if (service === 'connection') return { admit: () => ({ peer: 'fixture' }) };
      return undefined;
    },
    inject(names, run) {
      if (names.includes('webServer')) run(host);
      else run(gate);
      return { dispose() {} };
    },
    effect(run) {
      run();
    },
  };
  installRoutes(gate, {
    activation: { drainPendingWork() {} },
    check: async () => {},
    retrySources: async () => {},
    runAction: async () => ({ ok: false, error: 'unused' }),
    manageSources: async () => ({ ok: false, error: 'unused' }),
    buildExportDocument,
    runImport: async () => {},
    runUpgradeAll: async () => {},
    accountStatus: async () => ({ ok: true }),
    saveAccountSnapshot: async () => ({ ok: true }),
    previewAccount: async () => ({ ok: true }),
    applyAccount: async () => ({ ok: true }),
    acknowledge: async () => ({ ok: true }),
    setVersionIgnored: async () => ({ ok: true }),
    setUnverifiedIgnored: async () => ({ ok: true }),
    reschedule() {},
  });
  const handler = routes.get(EXPORT_PATH);
  equal(typeof handler, 'function', 'the export route should be registered');
  const invoke = () =>
    new Promise((resolve) => {
      const request = {
        method: 'GET',
        url: EXPORT_PATH,
        headers: { host: '127.0.0.1:55323' },
      };
      const response = {
        status: null,
        text: '',
        writeHead(status) {
          this.status = status;
        },
        end(text) {
          this.text = text;
          resolve(this);
        },
      };
      Promise.resolve(handler(request, response)).catch((error) => resolve({ status: 500, text: String(error) }));
    });

  resetReport('route-scan');
  let response = await invoke();
  equal(response.status, 409, 'export during a scan should return 409');
  let body = JSON.parse(response.text);
  equal(body.ok, false, 'the 409 body should report failure');
  ok(/正在进行中/.test(String(body.error)), 'the 409 body should be readable');
  ok(body.report && typeof body.report === 'object', 'the 409 body should keep the report snapshot');

  Object.assign(report, { running: false, startedAt: Date.now(), finishedAt: null, plugins: [], errors: [], upgradeAll: null, sync: null, accountSync: null });
  response = await invoke();
  equal(response.status, 409, 'export before a completed scan should return 409');
  body = JSON.parse(response.text);
  ok(/尚未完成一次插件检查/.test(String(body.error)), 'the unfinished-report 409 should be readable');

  Object.assign(report, { running: false, startedAt: Date.now(), finishedAt: Date.now(), plugins: [row()], errors: [], upgradeAll: null, sync: null, accountSync: null });
  response = await invoke();
  equal(response.status, 200, 'a completed report should still export');
  body = JSON.parse(response.text);
  equal(body.ok, true, 'the normal export body should stay successful');
  equal(body.document?.plugins?.length, 1, 'the normal export should contain the plugin');
  ok(typeof body.path === 'string' && fs.existsSync(body.path), 'the normal export should still write the document file');
});

await test('activation: a reloaded instance is woken when the old instance releases the lock', async () => {
  prepare('activation-reload');
  const wakeManager = manager({ listBundles: async () => [] });
  const ctx = { get: () => wakeManager };
  const previous = createActivation(ctx);
  const reloaded = await load('activation', '?reloaded');
  const current = reloaded.createActivation(ctx);
  let ready;
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const entered = new Promise((resolve) => {
    ready = resolve;
  });
  const delayed = manager({
    setBundleEnabled: async (_name, enabled) => {
      if (!enabled) {
        ready();
        await hold;
      }
      return applied;
    },
  });
  try {
    const active = runAction({ ctx: { get: () => delayed }, activation: previous }, name, 'repair');
    await Promise.race([entered, active]);
    const pending = current.check('manual', { allowUpdate: false });
    const queued = Boolean(current.queuedCheck);
    release();
    await active;
    const finished = await Promise.race([pending.then(() => true, () => false), delay(250, false)]);
    ok(queued, 'the check should queue while the old action holds the package lock');
    equal(finished, true, 'the reloaded activation should finish its queued check within 250ms of release');
    equal(Boolean(current.queuedCheck), false, 'the queued check slot should be cleared after it runs');
    ok(!locks.packagesInUse(), 'the package lock should be released after the old action');
  } finally {
    previous.dispose?.();
    current.dispose?.();
  }
});

await test('activation: disposed instances are removed from the wake registry', async () => {
  prepare('activation-dispose');
  const ctx = { get: () => manager({ listBundles: async () => [] }) };
  const a = createActivation(ctx);
  const b = createActivation(ctx);
  b.queuedCheck = { trigger: 'manual', options: { allowUpdate: false }, promise: Promise.resolve(), resolve() {}, reject() {} };
  b.dispose();
  a.drainPendingWork();
  ok(Boolean(b.queuedCheck), 'a disposed instance must not be drained by another instance');
  a.dispose();
  b.queuedCheck = null;
});

await test('release: exact version matching refuses longer versions and ambiguous assets', async () => {
  const asset = (fileName) => ({
    name: fileName,
    url: `https://github.com/fixture/updater/releases/download/v1.2.6/${fileName}`,
    apiUrl: 'https://api.github.com/repos/fixture/updater/releases/assets/1',
  });
  const exact = asset('updater-1.2.6.tgz');
  const longer = asset('updater-1.2.60.tgz');
  equal(pickReleaseAsset([longer, exact], 'v1.2.6'), exact, '1.2.60 must never be selected for 1.2.6');
  equal(pickReleaseAsset([exact, longer], 'v1.2.6'), exact, 'selection must not depend on asset order');
  equal(pickReleaseAsset([longer], 'v1.2.6'), null, 'a version-like wrong asset must not fall back to arbitrary selection');
  equal(pickReleaseAsset([asset('updater-1.2.6.tar.gz')], '1.2.6')?.name, 'updater-1.2.6.tar.gz', 'tar.gz should match');
  equal(pickReleaseAsset([asset('my-pkg-1.2.6-linux-x64.tgz')], 'v1.2.6')?.name, 'my-pkg-1.2.6-linux-x64.tgz', 'package/platform suffixes should match');
  equal(pickReleaseAsset([asset('my-pkg-v1.2.6-linux-x64.tgz')], 'v1.2.6')?.name, 'my-pkg-v1.2.6-linux-x64.tgz', 'a v-prefixed token should match');
  equal(pickReleaseAsset([asset('my-pkg-1.2.6-linux-x86_64.tgz')], 'v1.2.6')?.name, 'my-pkg-1.2.6-linux-x86_64.tgz', 'a compound platform suffix should match');
  equal(pickReleaseAsset([asset('my-pkg-1.2.6-beta.tgz')], 'v1.2.6'), null, 'prerelease suffix must not match a stable release');
  equal(pickReleaseAsset([asset('my-pkg-1.2.6.1.tgz')], 'v1.2.6'), null, 'a fourth numeric component must not match');
  equal(pickReleaseAsset([asset('my-pkg-1.2.6-linux.tgz'), asset('my-pkg-1.2.6-win.tgz')], 'v1.2.6'), null, 'ambiguous platform assets must return null');
  equal(pickReleaseAsset([asset('updater-linux.tgz')], 'v1.2.6')?.name, 'updater-linux.tgz', 'a single unversioned legacy asset may still be selected');
  equal(pickReleaseAsset([asset('updater-2.tgz')], 'v1.2.6'), null, 'a digit-bearing legacy name must not be mistaken for an unversioned asset');
  equal(pickReleaseAsset([asset('updater-linux.tgz'), asset('updater-win.tgz')], 'v1.2.6'), null, 'multiple unversioned assets are ambiguous');
  equal(pickReleaseAsset([asset('updater-1.2.6.tgz')], '2.0.0'), null, 'a different version token must not fall back silently');
  equal(versionFromTag('v1.2.6'), '1.2.6', 'the tag parser should still normalize v-prefixes');

  const okFetch = async () =>
    new Response(new Uint8Array([7, 9]), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  for (const mode of ['api', 'fallback']) {
    const calls = [];
    const fetched = await fetchGithubReleaseAsset(exact, 'fixture', 'updater', async (url) => {
      calls.push(url === exact.apiUrl ? 'api' : url === exact.url ? 'direct' : 'other');
      if (mode === 'fallback' && url === exact.apiUrl) throw new Error('fixture api unavailable');
      return okFetch();
    });
    equal(fetched.bytes?.length, 2, `the ${mode} release download should return bytes`);
    equal(calls.join(','), mode === 'api' ? 'api' : 'api,direct', `the ${mode} download order should match the contract`);
  }
  await assert.rejects(
    () => installGithubRelease({}, name, 'fixture', 'updater', { tag: '1.2.6', assets: [longer] }),
    /has no unique \.tgz asset for version 1\.2\.6/,
  );
  checks += 1;
});

console.log('TOTAL', checks, 'checks');
if (failures.length > 0) {
  console.error('FAILED', failures.length);
  process.exitCode = 1;
} else {
  console.log('ALL PASS');
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
