import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const profile = mkdtempSync(join(tmpdir(), 'dshu-v113-'));
process.env.DSH_PROFILE_DIR = profile;
const realFetch = globalThis.fetch;
const bundleManifest = () => ({ dsh: { bundle: {} }, name: 'fixture', version: '1.0.0' });
// Rollback validation reads full registry manifests. Keep the old fixture names
// deterministic instead of resolving unrelated public packages with the same name.
globalThis.fetch = async (url, options) => {
  if (String(url) === 'https://registry.npmjs.org/alpha') {
    return new Response(JSON.stringify({ name: 'alpha', versions: { '1.0.0': bundleManifest(), '1.1.0': bundleManifest(), '1.2.0': bundleManifest() } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://registry.npmjs.org/@scope%2Freal') {
    return new Response(JSON.stringify({ name: '@scope/real', versions: { '1.0.0': bundleManifest(), '2.0.0': bundleManifest() } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://registry.npmjs.org/omicron') {
    return new Response(JSON.stringify({ name: 'omicron', versions: { '1.0.0': bundleManifest(), '1.1.0': bundleManifest(), '1.2.0': bundleManifest() } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://registry.npmjs.org/dsh-panel-updater/1.1.3') {
    const manifest = { ...bundleManifest(), name: 'dsh-panel-updater', version: '1.1.3', repository: 'https://github.com/setoya/dsh-panel-updater' };
    return new Response(JSON.stringify(manifest), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, options);
};
writeFileSync(
  join(profile, 'dsh-updater.settings.json'),
  JSON.stringify({ autoCheck: false, autoUpdate: false, checkOnStartup: false, intervalMinutes: 120, ignored: [], ignoredVersions: [] }),
);

const { apply } = await import(new URL('../lib/index.js', import.meta.url).href);
const routes = new Map();
const calls = [];
const state = new Map();
const latestByName = new Map();
function syncPackage(item) {
  const dir = join(profile, 'node_modules', ...item.name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: item.name, version: item.version, dsh: { bundle: {} } }));
}
function seed(name, version, latest, aliasName = null) {
  const item = { name, version, latest, source: `npm:${aliasName ?? name}@${version}`, aliasName, availability: 'profile', enabled: true };
  state.set(name, item);
  syncPackage(item);
}
seed('alpha', '1.0.0', '1.1.0');
seed('beta', '2.0.0', '2.1.0');
seed('gamma', '1.0.0', '2.0.0', '@scope/real');
state.set('dsh-panel-updater', { name: 'dsh-panel-updater', version: '1.1.2', latest: '1.1.3', source: 'link:C:/dev/dsh-updater', availability: 'profile', enabled: true });

const manager = {
  async listBundles() { return [...state.values()].map((item) => ({ ...item })); },
  async listPlugins() { return []; },
  async listVersions(name) {
    const found = [...state.values()].find((item) => item.aliasName === name || item.name === name);
    return { status: 'listed', versions: found ? [{ version: found.latest, bundle: true, incompatible: false, prerelease: false }] : [] };
  },
  async updateBundle(name, version) {
    calls.push(['updateBundle', name, version]);
    const bundle = state.get(name);
    if (!bundle) return { result: { application: 'failed', error: { code: 'missing' } } };
    bundle.version = version;
    bundle.source = `npm:${bundle.aliasName ?? name}@${version}`;
    syncPackage(bundle);
    return { result: { application: 'applied' } };
  },
  async removeBundle(name) {
    calls.push(['removeBundle', name]);
    latestByName.set(name, state.get(name)?.latest);
    state.delete(name);
    rmSync(join(profile, 'node_modules', ...name.split('/')), { recursive: true, force: true });
    return { application: 'applied' };
  },
  async installBundle(spec) {
    calls.push(['installBundle', spec]);
    const aliased = /^([^@]+)@npm:(.+)@([^@]+)$/.exec(spec);
    const plain = /^([^@]+)@([^@]+)$/.exec(spec);
    assert.ok(aliased || plain, `fake installBundle received unexpected spec: ${spec}`);
    const [, name, aliasName, version] = aliased ?? [null, plain[1], plain[1], plain[2]];
    const item = { name, version, latest: state.get(name)?.latest ?? latestByName.get(name) ?? version, source: `npm:${aliasName}@${version}`, aliasName, availability: 'profile', enabled: true };
    state.set(name, item);
    syncPackage(item);
    return { application: 'applied' };
  },
  async setBundleEnabled() { return { application: 'applied' }; },
  async setPluginEnabled() { return { application: 'applied' }; },
};

const connection = { admit: () => ({}) };
const services = { pluginManager: manager, connection };
const ctx = {
  get: (name) => services[name],
  inject: (names, callback) => {
    if (names.includes('webServer')) {
      callback({ webServer: { register(def) { routes.set(def.path, def.handler); return () => {}; } }, effect: (factory) => factory(), get: (name) => services[name] });
      return () => {};
    }
    if (names.includes('connection')) return callback({ connection, authentication: {}, get: (name) => (name === 'connection' ? connection : undefined) });
    return () => {};
  },
  effect: (factory) => { factory(); },
};
apply(ctx);
assert.ok(routes.has('/api/dsh-updater/action'), 'action route registered');

async function call(path, body) {
  const handler = routes.get(path);
  assert.ok(handler, `missing route ${path}`);
  const req = new EventEmitter();
  Object.assign(req, { method: body === undefined ? 'GET' : 'POST', url: path, headers: { host: '127.0.0.1:9' }, socket: { encrypted: false } });
  let status = 0;
  let output = '';
  const res = { writeHead(code) { status = code; }, end(text = '') { output += text; } };
  const pending = handler(req, res);
  if (body !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(body)));
    req.emit('end');
  }
  await pending;
  return { status, body: output ? JSON.parse(output) : null };
}
const action = async (name, kind, extra = {}) => (await call('/api/dsh-updater/action', { name, action: kind, ...extra })).body;
const row = (report, name) => report.plugins.find((item) => item.name === name);
const settingsFile = join(profile, 'dsh-updater.settings.json');
const historyFile = join(profile, 'dsh-updater-history.json');

try {
  // 1. Read-only first check: newer versions are offered, nothing is installed.
  let res = await call('/api/dsh-updater/check', {});
  assert.equal(res.status, 200);
  assert.equal(row(res.body.report, 'alpha').from, '1.0.0');
  assert.equal(row(res.body.report, 'alpha').to, '1.1.0');
  // Alias checks use npmLatestVersion() directly against the public registry;
  // their install and rollback paths are exercised through manual actions instead.
  assert.equal(row(res.body.report, 'gamma').to, '1.0.0');
  assert.equal(state.get('alpha').version, '1.0.0');
  assert.equal(existsSync(historyFile), false);

  // 2. Keep alpha at 1.0.0 by ignoring only the pending version.
  let out = await action('alpha', 'ignore-version', { version: '1.1.0' });
  assert.equal(out.action.ok, true);
  assert.equal(out.action.status, 'ignored');
  assert.deepEqual(out.report.settings.ignoredVersions, ['alpha@1.1.0']);
  assert.equal(row(out.report, 'alpha').note, 'version-ignored');
  assert.equal(row(out.report, 'alpha').ignoredVersion, '1.1.0');
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).ignoredVersions, ['alpha@1.1.0']);
  assert.equal((await action('alpha', 'ignore-version', { version: '9.9.9' })).action.ok, false);

  // 3. Turn on auto-update: beta installs; alpha stays held.
  res = await call('/api/dsh-updater/settings', { autoUpdate: true });
  assert.equal(res.body.settings.autoUpdate, true);
  assert.deepEqual(res.body.settings.ignoredVersions, ['alpha@1.1.0']);
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'alpha').note, 'version-ignored');
  assert.equal(state.get('alpha').version, '1.0.0');
  assert.equal(state.get('beta').version, '2.1.0');
  assert.equal(state.get('gamma').version, '1.0.0');
  assert.equal(state.get('dsh-panel-updater').version, '1.1.2');
  assert.equal(row(res.body.report, 'beta').rollback.from, '2.0.0');
  assert.equal(row(res.body.report, 'gamma').rollback, null);
  const history = JSON.parse(readFileSync(historyFile, 'utf8'));
  assert.equal(history.filter((entry) => entry.name === 'alpha').length, 0);
  assert.equal(history.find((entry) => entry.name === 'beta').kind, 'registry');

  // 4. A second check must not reinstall ignored alpha, and keeps beta's rollback.
  res = await call('/api/dsh-updater/check', {});
  assert.equal(state.get('alpha').version, '1.0.0');
  assert.equal(row(res.body.report, 'alpha').note, 'version-ignored');
  assert.equal(row(res.body.report, 'beta').rollback.from, '2.0.0');

  // 5. Restore alpha, then manual upgrade records its previous version.
  out = await action('alpha', 'restore-version', { version: '1.1.0' });
  assert.equal(out.action.ok, true);
  assert.equal(out.action.status, 'restored');
  assert.deepEqual(out.report.settings.ignoredVersions, []);
  assert.equal(row(out.report, 'alpha').status, 'skipped');
  assert.equal(row(out.report, 'alpha').note, 'deferred');
  assert.equal(row(out.report, 'alpha').to, '1.1.0');
  out = await action('alpha', 'upgrade');
  assert.equal(out.action.ok, true);
  assert.equal(state.get('alpha').version, '1.1.0');
  assert.equal(row(out.report, 'alpha').status, 'updated');
  assert.equal(row(out.report, 'alpha').rollback.from, '1.0.0');

  // 6. Roll alpha back. The bad version is ignored so auto-update cannot bounce it forward.
  out = await action('alpha', 'rollback', { version: '1.0.0' });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'rolled-back');
  assert.equal(state.get('alpha').version, '1.0.0');
  assert.deepEqual(out.report.settings.ignoredVersions, ['alpha@1.1.0']);
  assert.equal(row(out.report, 'alpha').rollback, null);
  let entries = JSON.parse(readFileSync(historyFile, 'utf8'));
  assert.ok(entries.find((entry) => entry.name === 'alpha' && entry.to === '1.1.0').rolledBackAt > 0);
  assert.equal(entries[0].kind, 'rollback');
  assert.equal(entries[0].rollbackable, false);
  assert.equal((await action('alpha', 'rollback')).action.ok, false, 'same record cannot be rolled back twice');
  if (process.env.DSHU_FIXTURE) writeFileSync(process.env.DSHU_FIXTURE, JSON.stringify(out.report));

  // 7. Manual alias upgrade and rollback use npm alias specs, never a plain registry update.
  out = await action('gamma', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(state.get('gamma').version, '2.0.0');
  assert.equal(row(out.report, 'gamma').rollback.kind, 'alias');
  assert.equal(row(out.report, 'gamma').rollback.from, '1.0.0');
  assert.equal(JSON.parse(readFileSync(historyFile, 'utf8')).find((entry) => entry.name === 'gamma').kind, 'alias');
  calls.length = 0;
  out = await action('gamma', 'rollback', { version: '1.0.0' });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.deepEqual(calls, [['removeBundle', 'gamma'], ['installBundle', 'gamma@npm:@scope/real@1.0.0']]);
  assert.equal(state.get('gamma').version, '1.0.0');
  assert.equal(state.get('gamma').aliasName, '@scope/real');

  // 8. After rollback, auto-update still respects the hold; beta can still update to a newer release later.
  res = await call('/api/dsh-updater/check', {});
  assert.equal(state.get('alpha').version, '1.0.0');
  assert.equal(row(res.body.report, 'alpha').note, 'version-ignored');
  assert.equal(state.get('gamma').version, '1.0.0');
  assert.equal(out.report.settings.ignoredVersions.includes('gamma@2.0.0'), true);
  state.get('alpha').latest = '1.2.0';
  res = await call('/api/dsh-updater/check', {});
  assert.equal(state.get('alpha').version, '1.2.0', 'newer release than the ignored one is eligible');
  assert.equal(row(res.body.report, 'alpha').rollback.from, '1.0.0');

  // 9. Batch upgrade skips ignored rows; rollback of gamma leaves beta untouched.
  state.get('beta').latest = '2.2.0';
  res = await call('/api/dsh-updater/check', {});
  assert.equal(state.get('beta').version, '2.2.0');
  assert.equal(state.get('gamma').version, '1.0.0');

  // 10. Corrupt / hostile history is ignored rather than executed.
  writeFileSync(historyFile, JSON.stringify([{ name: 'gamma', from: '9.9.9', to: '1.0.0', rollbackable: true }, null, 'x']));
  res = await call('/api/dsh-updater/check', {});
  assert.equal(res.status, 200);
  assert.equal(row(res.body.report, 'gamma').rollback, null);
  out = await action('gamma', 'rollback');
  assert.equal(out.action.ok, false);

  // 11. Restore points: failed manual upgrade restores the old package.
  res = await call('/api/dsh-updater/settings', { autoUpdate: false });
  assert.equal(res.body.settings.autoUpdate, false);
  seed('delta', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'delta').to, '1.1.0');
  const originalUpdate = manager.updateBundle.bind(manager);
  let nextUpdateFault = null;
  let updateGate = null;
  manager.updateBundle = async (name, version) => {
    if (updateGate?.name === name) {
      updateGate.started();
      await updateGate.release;
      updateGate = null;
    }
    if (nextUpdateFault?.name === name && nextUpdateFault.kind === 'incompatible') {
      nextUpdateFault = null;
      return {
        result: {
          application: 'failed',
          error: {
            code: 'incompatible-version',
            incompatible: [{
              requirements: { 'engines.dsh': '>=99.0.0' },
              runtimeVersion: '0.4.0-rc.1',
            }],
          },
        },
      };
    }
    const result = await originalUpdate(name, version);
    if (nextUpdateFault?.name === name) {
      const kind = nextUpdateFault.kind;
      nextUpdateFault = null;
      if (kind === 'throw') throw new Error('simulated activation crash');
      if (kind === 'cancelled') return { result: { application: 'cancelled' } };
      return { result: { application: 'failed', error: { code: 'activation', diagnostic: 'simulated activation failure' } } };
    }
    return result;
  };
  nextUpdateFault = { name: 'delta', kind: 'failed' };
  out = await action('delta', 'upgrade');
  assert.equal(out.action.ok, false, JSON.stringify(out.action));
  assert.equal(out.action.status, 'failed-restored', JSON.stringify(out.action));
  assert.match(out.action.error, /已恢复 delta@1\.0\.0/);
  assert.equal(state.get('delta').version, '1.0.0');
  assert.equal(row(out.report, 'delta').note, 'update-failed-restored');
  assert.equal(row(out.report, 'delta').restorePoints[0].status, 'restored');

  // 12. Successful upgrade keeps an integrity-checked ready restore point,
  // and a manual restore also snapshots the state it replaces.
  out = await action('delta', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(state.get('delta').version, '1.1.0');
  const readyPoint = row(out.report, 'delta').restorePoints.find((item) => item.status === 'ready' && item.from === '1.0.0' && item.to === '1.1.0');
  assert.ok(readyPoint, 'upgrade must retain a ready restore point');
  const linkedHistory = JSON.parse(readFileSync(historyFile, 'utf8')).find((entry) => entry.name === 'delta' && entry.to === '1.1.0');
  assert.equal(linkedHistory.checkpointId, readyPoint.id);
  out = await action('delta', 'restore-point', { id: readyPoint.id });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'restored-point');
  assert.equal(out.action.mode, 'package-manager');
  assert.equal(out.action.restartRequired, false);
  assert.equal(state.get('delta').version, '1.0.0');
  assert.ok(out.report.settings.ignoredVersions.includes('delta@1.1.0'));
  assert.equal(row(out.report, 'delta').note, 'restored-point');
  assert.equal(row(out.report, 'delta').restorePoints.find((item) => item.id === readyPoint.id).status, 'restored');
  const safetyPoint = row(out.report, 'delta').restorePoints.find((item) => item.id === out.action.safetyId);
  assert.ok(safetyPoint && safetyPoint.status === 'ready' && safetyPoint.action === 'safety' && safetyPoint.from === '1.1.0');
  assert.equal(JSON.parse(readFileSync(historyFile, 'utf8'))[0].kind, 'restore');
  const removed = await action('delta', 'delete-restore', { id: safetyPoint.id });
  assert.equal(removed.action.ok, true);
  assert.equal(row(removed.report, 'delta').restorePoints.some((item) => item.id === safetyPoint.id), false);

  // 13. Automatic update restores on both a returned Host failure and a thrown
  // activation error. In both cases the manager is used and the disk is verified.
  seed('epsilon', '1.0.0', '1.1.0');
  nextUpdateFault = { name: 'epsilon', kind: 'failed' };
  res = await call('/api/dsh-updater/settings', { autoUpdate: true });
  assert.equal(res.body.settings.autoUpdate, true);
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'epsilon').to, '1.1.0');
  assert.equal(state.get('epsilon').version, '1.0.0');
  assert.equal(row(res.body.report, 'epsilon').note, 'update-failed-restored');
  assert.equal(res.body.report.errors.some((item) => item.stage === 'recovery' && item.target === 'epsilon@1.0.0'), false);
  nextUpdateFault = { name: 'epsilon', kind: 'throw' };
  res = await call('/api/dsh-updater/check', {});
  assert.equal(state.get('epsilon').version, '1.0.0');
  assert.equal(row(res.body.report, 'epsilon').note, 'update-failed-restored');
  assert.equal(res.body.report.errors.some((item) => item.stage === 'recovery'), false);

  // 14. Last-resort physical restoration: if the package manager cannot put
  // the old release back, verified files win and the result is never mislabeled
  // as hot-reloaded. This is the path for a broken profile/lockfile.
  seed('zeta', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'zeta').to, '1.1.0');
  out = await action('zeta', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  const zetaPoint = row(out.report, 'zeta').restorePoints.find((item) => item.status === 'ready' && item.from === '1.0.0');
  assert.ok(zetaPoint);
  const originalInstall = manager.installBundle.bind(manager);
  manager.installBundle = async (spec) => {
    if (spec === 'zeta@1.0.0') throw new Error('simulated pnpm rollback failure');
    return originalInstall(spec);
  };
  try {
    out = await action('zeta', 'restore-point', { id: zetaPoint.id });
  } finally {
    manager.installBundle = originalInstall;
  }
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'restored-point');
  assert.equal(out.action.mode, 'verified-files');
  assert.equal(out.action.restartRequired, true);
  const zetaDir = join(profile, 'node_modules', 'zeta');
  assert.equal(JSON.parse(readFileSync(join(zetaDir, 'package.json'), 'utf8')).version, '1.0.0');
  assert.equal(row(out.report, 'zeta').note, 'restart-required');
  assert.equal(row(out.report, 'zeta').restorePoints.find((item) => item.id === zetaPoint.id).status, 'restored');

  // 15. Batch ("upgrade all") follows the same restore-point contract as a
  // single or automatic update: snapshot first, recover a failed item, retain
  // a ready point and history link for success, never touch ignored rows.
  res = await call('/api/dsh-updater/settings', { autoUpdate: false });
  assert.equal(res.body.settings.autoUpdate, false);
  seed('eta', '1.0.0', '1.1.0');
  seed('theta', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'eta').to, '1.1.0');
  assert.equal(row(res.body.report, 'theta').to, '1.1.0');
  nextUpdateFault = { name: 'eta', kind: 'failed' };
  let started = await call('/api/dsh-updater/upgrade-all', {});
  assert.equal(started.status, 202);
  let finished = null;
  for (let tries = 0; tries < 400; tries++) {
    const status = await call('/api/dsh-updater/status');
    if (status.body.report.upgradeAll?.finishedAt) {
      finished = status.body.report;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(finished, 'batch upgrade settles');
  assert.equal(finished.upgradeAll.running, false);
  const etaBatch = finished.upgradeAll.items.find((item) => item.name === 'eta');
  const thetaBatch = finished.upgradeAll.items.find((item) => item.name === 'theta');
  assert.equal(etaBatch.status, 'failed');
  assert.equal(etaBatch.restored, true, JSON.stringify(etaBatch));
  assert.equal(etaBatch.restoreMode, 'package-manager');
  assert.ok(etaBatch.checkpointId, 'failed batch item reports its restore point');
  assert.equal(state.get('eta').version, '1.0.0');
  assert.equal(row(finished, 'eta').note, 'update-failed-restored');
  const etaPoint = row(finished, 'eta').restorePoints.find((item) => item.id === etaBatch.checkpointId);
  assert.ok(etaPoint && etaPoint.status === 'restored');
  assert.equal(thetaBatch.status, 'updated', JSON.stringify(thetaBatch));
  assert.equal(state.get('theta').version, '1.1.0');
  assert.equal(row(finished, 'theta').status, 'updated');
  assert.equal(row(finished, 'theta').rollback.from, '1.0.0');
  const thetaPoint = row(finished, 'theta').restorePoints.find((item) => item.id === thetaBatch.checkpointId);
  assert.ok(thetaPoint && thetaPoint.status === 'ready' && thetaPoint.from === '1.0.0' && thetaPoint.to === '1.1.0');
  const thetaHistory = JSON.parse(readFileSync(historyFile, 'utf8')).find((entry) => entry.name === 'theta' && entry.to === '1.1.0');
  assert.equal(thetaHistory.checkpointId, thetaPoint.id);
  assert.equal(state.get('alpha').version, '1.2.0', 'ignored/held rows are never changed by batch');
  assert.equal(finished.upgradeAll.items.some((item) => item.name === 'alpha'), false);

  // 16. Cooperative cancel: wait for the package already in flight, never
  // start the next target, report accurate progress, and reset for a new batch.
  res = await call('/api/dsh-updater/upgrade-all/cancel', {});
  assert.equal(res.status, 409);
  assert.equal(res.body.ok, false);
  seed('iota', '1.0.0', '1.1.0');
  seed('kappa', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  const pendingNames = res.body.report.plugins
    .filter((item) => item.name !== 'dsh-panel-updater' && item.to && item.to !== item.from && !['version-ignored', 'incompatible-host'].includes(item.note))
    .map((item) => item.name);
  assert.ok(pendingNames.length >= 2, 'batch has at least two pending targets');
  const firstTarget = pendingNames[0];
  let releaseCurrent;
  let markStarted;
  const startedCurrent = new Promise((resolve) => { markStarted = resolve; });
  updateGate = {
    name: firstTarget,
    started: markStarted,
    release: new Promise((resolve) => { releaseCurrent = resolve; }),
  };
  started = await call('/api/dsh-updater/upgrade-all', {});
  assert.equal(started.status, 202);
  await startedCurrent;
  let liveBatch = (await call('/api/dsh-updater/status')).body.report.upgradeAll;
  assert.equal(liveBatch.running, true);
  assert.equal(liveBatch.current, firstTarget);
  assert.equal(liveBatch.processed, 0);
  assert.equal(liveBatch.total, pendingNames.length);
  assert.equal(liveBatch.remaining, pendingNames.length);
  res = await call('/api/dsh-updater/upgrade-all/cancel', {});
  assert.equal(res.status, 202);
  assert.equal(res.body.cancelling, true);
  assert.equal(res.body.report.upgradeAll.cancelRequested, true);
  assert.equal(res.body.report.upgradeAll.running, true, 'cancel waits for the in-flight package operation');
  releaseCurrent();
  finished = null;
  for (let tries = 0; tries < 400; tries++) {
    const status = await call('/api/dsh-updater/status');
    if (status.body.report.upgradeAll?.finishedAt) {
      finished = status.body.report;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(finished, 'cancelled batch settles');
  assert.equal(finished.upgradeAll.running, false);
  assert.equal(finished.upgradeAll.cancelled, true);
  assert.equal(finished.upgradeAll.cancelRequested, true);
  assert.equal(finished.upgradeAll.current, null);
  assert.equal(finished.upgradeAll.items.length, 1, 'only the in-flight target ran');
  assert.equal(finished.upgradeAll.items[0].name, firstTarget);
  assert.equal(finished.upgradeAll.items[0].status, 'updated');
  assert.equal(finished.upgradeAll.processed, 1);
  assert.equal(finished.upgradeAll.remaining, pendingNames.length - 1);
  assert.equal(state.get(firstTarget).version, '1.1.0');
  for (const name of pendingNames.slice(1)) assert.equal(state.get(name).version, '1.0.0', `${name} was not installed after cancel`);
  assert.equal(row(finished, firstTarget).restorePoints[0].status, 'ready');
  // A later batch starts clean and processes the remaining rows.
  started = await call('/api/dsh-updater/upgrade-all', {});
  assert.equal(started.status, 202);
  finished = null;
  for (let tries = 0; tries < 400; tries++) {
    const status = await call('/api/dsh-updater/status');
    const batch = status.body.report.upgradeAll;
    if (batch?.finishedAt && batch.startedAt !== undefined && !batch.cancelled) {
      finished = status.body.report;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(finished, 'next batch settles');
  assert.equal(finished.upgradeAll.cancelled, false);
  assert.equal(finished.upgradeAll.cancelRequested, false);
  assert.ok(finished.upgradeAll.items.length >= pendingNames.length - 1);
  for (const name of pendingNames.slice(1)) assert.equal(state.get(name).version, '1.1.0', `${name} updated by the next batch`);

  // 17. A Host cancellation is a failure, never an "updated" row or history entry.
  seed('lambda', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'lambda').to, '1.1.0');
  nextUpdateFault = { name: 'lambda', kind: 'cancelled' };
  out = await action('lambda', 'upgrade');
  assert.equal(out.action.ok, false, JSON.stringify(out.action));
  assert.equal(out.action.status, 'failed-restored', JSON.stringify(out.action));
  assert.match(out.action.error, /取消/);
  assert.equal(state.get('lambda').version, '1.0.0');
  assert.equal(row(out.report, 'lambda').status, 'failed');
  assert.equal(row(out.report, 'lambda').note, 'update-failed-restored');
  assert.equal(row(out.report, 'lambda').restorePoints[0].status, 'restored');
  assert.equal(
    JSON.parse(readFileSync(historyFile, 'utf8')).some((entry) => entry.name === 'lambda' && entry.to === '1.1.0' && !entry.rolledBackAt),
    false,
    'cancelled update must not be recorded as a successful update',
  );

  // 18. A broken/missing install can still be recovered even when the stale
  // bundle object still advertises a version and no safety point can be saved.
  seed('mu', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  out = await action('mu', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  const muPoint = row(out.report, 'mu').restorePoints.find((item) => item.status === 'ready' && item.from === '1.0.0');
  assert.ok(muPoint);
  rmSync(join(profile, 'node_modules', 'mu'), { recursive: true, force: true });
  out = await action('mu', 'restore-point', { id: muPoint.id });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'restored-point');
  assert.equal(out.action.mode, 'package-manager');
  assert.match(out.action.warning ?? '', /无法创建保护恢复点/);
  assert.equal(state.get('mu').version, '1.0.0');
  assert.equal(row(out.report, 'mu').from, '1.0.0');

  // 19. If the package manager writes the right package bytes but leaves the
  // profile declarations drifted, fall back to the verified snapshot and repair
  // those declarations instead of claiming a clean restore.
  seed('nu', '1.0.0', '1.1.0');
  writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nnu: 1.0.0\n');
  res = await call('/api/dsh-updater/check', {});
  out = await action('nu', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  const nuPoint = row(out.report, 'nu').restorePoints.find((item) => item.status === 'ready' && item.from === '1.0.0');
  assert.ok(nuPoint);
  writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nnu: 1.1.0\n');
  const nuInstall = manager.installBundle.bind(manager);
  manager.installBundle = async (spec) => {
    const result = await nuInstall(spec);
    if (spec === 'nu@1.0.0') writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9\nnu: drifted\n');
    return result;
  };
  try {
    out = await action('nu', 'restore-point', { id: nuPoint.id });
  } finally {
    manager.installBundle = nuInstall;
  }
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.mode, 'verified-files');
  assert.equal(out.action.restartRequired, true);
  assert.match(out.action.restoreWarning ?? '', /恢复点恢复.*不一致|恢复点恢复失败|配置声明与恢复点不一致|声明/);
  assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), 'lockfileVersion: 9\nnu: 1.0.0\n');
  assert.equal(state.get('nu').version, '1.0.0');

  // 20. A torn update-history write falls back to the last readable backup
  // rather than silently treating previous updates as never having happened.
  assert.ok(existsSync(`${historyFile}.bak`), 'atomic history writer keeps a backup');
  writeFileSync(historyFile, '{"truncated":');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(res.status, 200);
  assert.equal(row(res.body.report, 'kappa').rollback?.from, '1.0.0');

  // 21. Restoring the oldest checkpoint when the store is full must protect
  // the restore target while the new safety point prunes a different old one.
  seed('xi', '1.0.0', '1.1.0');
  const xiVersions = ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0', '1.7.0', '1.8.0'];
  for (let index = 1; index < xiVersions.length; index += 1) {
    state.get('xi').latest = xiVersions[index];
    res = await call('/api/dsh-updater/check', {});
    out = await action('xi', 'upgrade');
    assert.equal(out.action.ok, true, `xi upgrade ${xiVersions[index]}: ${JSON.stringify(out.action)}`);
    assert.equal(state.get('xi').version, xiVersions[index]);
  }
  res = await call('/api/dsh-updater/check', {});
  const xiPoints = row(res.body.report, 'xi').restorePoints;
  assert.equal(xiPoints.length, 8, 'the checkpoint cap is full');
  const oldestXi = xiPoints.find((item) => item.from === '1.0.0' && item.to === '1.1.0');
  assert.ok(oldestXi, 'oldest restore point survived retention while it was newest');
  out = await action('xi', 'restore-point', { id: oldestXi.id });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.mode, 'package-manager');
  assert.equal(state.get('xi').version, '1.0.0');
  assert.equal(out.report.plugins.find((item) => item.name === 'xi').restorePoints.length, 8);
  assert.equal(
    out.report.plugins.find((item) => item.name === 'xi').restorePoints.find((item) => item.id === oldestXi.id)?.status,
    'restored',
  );
  assert.equal(
    out.report.plugins.find((item) => item.name === 'xi').restorePoints.some((item) => item.id === out.action.safetyId),
    true,
    'the safety point is kept and a different old point is pruned',
  );

  // 22. A check requested while another check is running is queued and reruns
  // once, seeing state that changed during the first cycle. A source retry
  // requested during another retry is likewise replayed before queued checks.
  seed('omicron', '1.0.0', '1.1.0');
  const listBundlesOriginal = manager.listBundles.bind(manager);
  let listBundlesCalls = 0;
  let listActive = 0;
  let listMaxActive = 0;
  let markListStarted;
  const listStarted = new Promise((resolve) => { markListStarted = resolve; });
  let releaseListGate;
  const listGate = new Promise((resolve) => { releaseListGate = resolve; });
  manager.listBundles = async () => {
    listActive += 1;
    listMaxActive = Math.max(listMaxActive, listActive);
    const callNumber = ++listBundlesCalls;
    try {
      if (callNumber === 1) {
        markListStarted();
        await listGate;
      }
      return await listBundlesOriginal();
    } finally {
      listActive -= 1;
    }
  };
  let firstCheckPromise;
  let secondCheckPromise;
  try {
    firstCheckPromise = call('/api/dsh-updater/check', {});
    await listStarted;
    state.get('omicron').latest = '1.2.0';
    secondCheckPromise = call('/api/dsh-updater/check', {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(listBundlesCalls, 1, 'second check waits instead of overlapping the first');
    releaseListGate();
    const [firstCheck, secondCheck] = await Promise.all([firstCheckPromise, secondCheckPromise]);
    assert.equal(firstCheck.status, 200);
    assert.equal(secondCheck.status, 200);
    assert.equal(row(secondCheck.body.report, 'omicron').to, '1.2.0', 'queued check reads fresh state');
    assert.equal(listBundlesCalls, 2, 'exactly one queued cycle followed the running cycle');
    assert.equal(listMaxActive, 1, 'status/check cycles never overlap');
  } finally {
    manager.listBundles = listBundlesOriginal;
  }
  let sourceCalls = 0;
  let markSourceStarted;
  const sourceStarted = new Promise((resolve) => { markSourceStarted = resolve; });
  let releaseSourceGate;
  const sourceGate = new Promise((resolve) => { releaseSourceGate = resolve; });
  services.pluginMarket = {
    listIndexes() { return [{ url: 'https://fixture.invalid/index.json', title: 'Fixture source' }]; },
    async search() {
      const callNumber = ++sourceCalls;
      if (callNumber === 1) {
        markSourceStarted();
        await sourceGate;
      }
      return { entries: [], nextOffset: null };
    },
  };
  const retryOne = await call('/api/dsh-updater/retry-sources', {});
  assert.equal(retryOne.status, 202);
  await sourceStarted;
  const retryTwo = await call('/api/dsh-updater/retry-sources', {});
  assert.equal(retryTwo.status, 202);
  const queuedCheckPromise = call('/api/dsh-updater/check', {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  releaseSourceGate();
  const queuedCheck = await queuedCheckPromise;
  assert.equal(queuedCheck.status, 200);
  assert.ok(sourceCalls >= 3, `queued source retry + queued check both ran (${sourceCalls})`);
  assert.equal(queuedCheck.body.report.sources.some((source) => source.url === 'https://fixture.invalid/index.json' && source.reachable), true);

  // 23. A check in flight owns the report and package lane. Import, batch and
  // account apply must be refused instead of resetting the live report before
  // any package guard runs. A malformed market index list becomes a source
  // warning, not an uncaught route crash.
  let checkGateStarted;
  const checkGateReady = new Promise((resolve) => { checkGateStarted = resolve; });
  let releaseCheckGate;
  const checkGate = new Promise((resolve) => { releaseCheckGate = resolve; });
  const listForRace = manager.listBundles.bind(manager);
  manager.listBundles = async () => {
    checkGateStarted();
    await checkGate;
    return listForRace();
  };
  try {
    const runningCheck = call('/api/dsh-updater/check', {});
    await checkGateReady;
    const importWhileChecking = await call('/api/dsh-updater/import', { action: 'replace', document: { format: 'dsh-updater/sync', version: 2, plugins: [] } });
    assert.equal(importWhileChecking.status, 409);
    assert.equal(importWhileChecking.body.report.running, true, 'refused import must not reset the live check');
    assert.notEqual(importWhileChecking.body.report.sync?.running, true);
    const previousBatch = (await call('/api/dsh-updater/status')).body.report.upgradeAll;
    const batchWhileChecking = await call('/api/dsh-updater/upgrade-all', {});
    assert.equal(batchWhileChecking.status, 409);
    assert.equal(batchWhileChecking.body.report.upgradeAll?.finishedAt, previousBatch?.finishedAt, 'refused batch must not overwrite the previous batch report');
    const accountWhileChecking = await call('/api/dsh-updater/account/apply', { names: ['alpha'] });
    assert.equal(accountWhileChecking.status, 409);
    assert.equal(state.get('alpha').version, '1.2.0');
    releaseCheckGate();
    const finishedCheck = await runningCheck;
    assert.equal(finishedCheck.status, 200);
  } finally {
    manager.listBundles = listForRace;
  }
  services.pluginMarket = {
    listIndexes() { return { not: 'an array' }; },
    async search() { throw new Error('malformed index list must not reach search'); },
  };
  try {
    const malformed = await call('/api/dsh-updater/retry-sources', {});
    assert.equal(malformed.status, 202);
    let sourcesSettled = null;
    for (let tries = 0; tries < 200; tries += 1) {
      const status = await call('/api/dsh-updater/status');
      if (!status.body.report.retryingSources) {
        sourcesSettled = status.body.report;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(sourcesSettled, 'malformed source list settles without throwing');
    assert.equal(sourcesSettled.sources.length, 0);
    assert.equal(sourcesSettled.errors.some((entry) => entry.stage === 'source-list' && entry.severity === 'warning'), true);
  } finally {
    delete services.pluginMarket;
  }

  // 24. An incompatible Host refusal never rolls back or records a normal
  // failure. Counts move from current to skipped, and subsequent row updates
  // update buckets rather than adding a second "updated" count. A restore
  // history kind survives the next history write.
  seed('sigma', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'sigma').to, '1.1.0');
  const beforeIncompatible = res.body.report.counts;
  nextUpdateFault = { name: 'sigma', kind: 'incompatible' };
  out = await action('sigma', 'upgrade');
  assert.equal(out.action.ok, false, JSON.stringify(out.action));
  assert.equal(out.action.status, 'incompatible-host');
  assert.match(out.action.error, /不兼容/);
  assert.equal(state.get('sigma').version, '1.0.0');
  assert.equal(row(out.report, 'sigma').status, 'skipped');
  assert.equal(row(out.report, 'sigma').note, 'incompatible-host');
  assert.equal(row(out.report, 'sigma').requiresHost, '>=99.0.0');
  assert.equal(row(out.report, 'sigma').hostVersion, '0.4.0-rc.1');
  assert.equal(out.report.counts.skipped, beforeIncompatible.skipped);
  assert.equal(out.report.counts.current, beforeIncompatible.current);
  assert.equal(out.report.counts.updated, beforeIncompatible.updated);
  assert.equal(out.report.counts.failed, beforeIncompatible.failed);
  assert.equal(row(out.report, 'sigma').restorePoints.some((point) => point.status === 'restored'), false);

  seed('tau', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  const beforeTau = res.body.report.counts;
  out = await action('tau', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.report.counts.current, beforeTau.current);
  assert.equal(out.report.counts.skipped, beforeTau.skipped - 1);
  assert.equal(out.report.counts.updated, beforeTau.updated + 1);
  const tauPoint = row(out.report, 'tau').restorePoints.find((point) => point.status === 'ready' && point.from === '1.0.0' && point.to === '1.1.0');
  assert.ok(tauPoint);
  const tauUpdatedCount = out.report.counts.updated;
  out = await action('tau', 'restore-point', { id: tauPoint.id });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.report.counts.updated, tauUpdatedCount, 'restore does not double-count an already updated row');
  assert.equal(JSON.parse(readFileSync(historyFile, 'utf8'))[0].kind, 'restore');
  seed('upsilon', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  out = await action('upsilon', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(
    JSON.parse(readFileSync(historyFile, 'utf8')).some((entry) => entry.name === 'tau' && entry.kind === 'restore'),
    true,
    'a successful write keeps restore entries',
  );
  const orphan = join(profile, 'dsh-updater-checkpoints', '.partial-orphan');
  mkdirSync(orphan, { recursive: true });
  writeFileSync(join(orphan, 'junk'), 'left by an interrupted checkpoint transaction');
  out = await action('tau', 'checkpoint');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(existsSync(orphan), false, 'retention cleans interrupted staging directories');

  // 25. Batch upgrade also treats an incompatible Host verdict as a skip,
  // without recovery, history, or a failed-update row.
  seed('phi', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'phi').to, '1.1.0');
  nextUpdateFault = { name: 'phi', kind: 'incompatible' };
  started = await call('/api/dsh-updater/upgrade-all', {});
  assert.equal(started.status, 202);
  finished = null;
  for (let tries = 0; tries < 400; tries += 1) {
    const status = await call('/api/dsh-updater/status');
    if (status.body.report.upgradeAll?.finishedAt) {
      finished = status.body.report;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(finished, 'batch with incompatible item settles');
  const phiItem = finished.upgradeAll.items.find((item) => item.name === 'phi');
  assert.ok(phiItem);
  assert.equal(phiItem.status, 'skipped');
  assert.equal(phiItem.reason, 'incompatible-host');
  assert.equal(state.get('phi').version, '1.0.0');
  assert.equal(row(finished, 'phi').status, 'skipped');
  assert.equal(row(finished, 'phi').note, 'incompatible-host');
  assert.equal(row(finished, 'phi').restorePoints.some((point) => point.status === 'restored'), false);
  assert.equal(state.get('sigma').version, '1.0.0', 'previously blocked version is not installed by a later batch');

  console.log('PASS backend 25 scenarios: compatibility, holds, alias, history guards, verified restore points, failed-update recovery, manual restore, physical fallback, verified batch recovery, cooperative cancel, cancellation semantics, damaged-install recovery, declaration drift, history backup, protected oldest restore point, serialized check/source retries, live-task route guards, malformed source lists, incompatible refusals, bucket counts, restore history retention, interrupted staging cleanup and batch incompatible skips');
} finally {
  globalThis.fetch = realFetch;
  rmSync(profile, { recursive: true, force: true });
}
