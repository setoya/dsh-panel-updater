import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const profile = mkdtempSync(join(tmpdir(), 'dshu-v113-'));
process.env.DSH_PROFILE_DIR = profile;
const realFetch = globalThis.fetch;
const githubUrls = [];
const bundleManifest = () => ({ dsh: { bundle: {} }, name: 'fixture', version: '1.0.0' });
const npmArchiveLatest = new Map([
  ['zeta-archive', '1.0.0'],
  ['eta-archive', '1.2.0'],
  ['theta-archive', '1.2.0'],
  ['iota-archive', '1.2.0'],
  ['lambda-archive', '1.2.0'],
]);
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
  const archiveLatest = /^https:\/\/registry\.npmjs\.org\/([^/]+)\/latest$/.exec(String(url));
  if (archiveLatest && npmArchiveLatest.has(archiveLatest[1])) {
    const name = archiveLatest[1];
    return new Response(JSON.stringify({ ...bundleManifest(), name, version: npmArchiveLatest.get(name) }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const archiveMeta = /^https:\/\/registry\.npmjs\.org\/([^/]+)$/.exec(String(url));
  if (archiveMeta && npmArchiveLatest.has(archiveMeta[1])) {
    const name = archiveMeta[1];
    const latest = npmArchiveLatest.get(name);
    const versions = {};
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) versions[version] = { ...bundleManifest(), name, version };
    if (!versions[latest]) versions[latest] = { ...bundleManifest(), name, version: latest };
    return new Response(JSON.stringify({ name, versions }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://registry.npmjs.org/dsh-panel-updater/1.1.3') {
    const manifest = { ...bundleManifest(), name: 'dsh-panel-updater', version: '1.1.3', repository: 'https://github.com/setoya/dsh-panel-updater' };
    return new Response(JSON.stringify(manifest), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (/^https:\/\/(api\.github\.com|github\.com|release-assets\.githubusercontent\.com|objects\.githubusercontent\.com)\//.test(String(url))) {
    githubUrls.push(String(url));
  }
  const ghLatest = /^https:\/\/api\.github\.com\/repos\/itest\/(api-first|browser-fallback)\/releases\/latest$/.exec(String(url));
  if (ghLatest) {
    const repo = ghLatest[1];
    return new Response(JSON.stringify({
      tag_name: 'v1.1.0',
      assets: [{
        name: `${repo}-1.1.0.tgz`,
        url: `https://api.github.com/repos/itest/${repo}/releases/assets/${repo === 'api-first' ? 501 : 502}`,
        browser_download_url: `https://github.com/itest/${repo}/releases/download/v1.1.0/${repo}-1.1.0.tgz`,
        size: 4,
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://api.github.com/repos/itest/api-first/releases/assets/501') {
    return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/itest/501' } });
  }
  if (String(url) === 'https://release-assets.githubusercontent.com/itest/501') {
    return new Response(Buffer.from('tgz1'), { status: 200 });
  }
  if (String(url) === 'https://api.github.com/repos/itest/browser-fallback/releases/assets/502') {
    return new Response('{"message":"unavailable"}', { status: 404, headers: { 'content-type': 'application/json' } });
  }
  if (String(url) === 'https://github.com/itest/browser-fallback/releases/download/v1.1.0/browser-fallback-1.1.0.tgz') {
    return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/itest/502' } });
  }
  if (String(url) === 'https://objects.githubusercontent.com/itest/502') {
    return new Response(Buffer.from('tgz2'), { status: 200 });
  }
  return realFetch(url, options);
};
writeFileSync(
  join(profile, 'dsh-updater.settings.json'),
  JSON.stringify({ autoCheck: false, autoUpdate: false, checkOnStartup: false, intervalMinutes: 120, ignored: [], ignoredVersions: [] }),
);

const {
  apply,
  internals,
  trustedGithubAssetApiUrl,
  fetchGithubReleaseAsset,
} = await import(new URL('../lib/index.js', import.meta.url).href);
const routes = new Map();
const calls = [];
const state = new Map();
const latestByName = new Map();
let failInstallOnce = null;
let externalDuringUpdate = null;
function syncPackage(item) {
  const dir = join(profile, 'node_modules', ...item.name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: item.name, version: item.version, dsh: { bundle: {} } }));
  writeFileSync(join(dir, 'index.js'), `export const version = ${JSON.stringify(item.version)};\n`);
}
function seed(name, version, latest, aliasName = null) {
  const item = { name, version, latest, source: `npm:${aliasName ?? name}@${version}`, aliasName, availability: 'profile', enabled: true };
  state.set(name, item);
  syncPackage(item);
}
function seedArchive(name, version, latest) {
  const leaf = name.includes('/') ? name.split('/').pop() : name;
  const item = {
    name,
    version,
    latest,
    source: `https://registry.npmmirror.com/${name}/-/${leaf}-${version}.tgz`,
    aliasName: null,
    availability: 'profile',
    enabled: true,
  };
  state.set(name, item);
  syncPackage(item);
}
function seedGithub(name, version, owner, repo) {
  const item = {
    name,
    version,
    latest: version,
    source: `file:C:/fixture/${name}`,
    aliasName: null,
    availability: 'profile',
    enabled: true,
  };
  state.set(name, item);
  syncPackage(item);
  const manifestFile = join(profile, 'node_modules', ...name.split('/'), 'package.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  manifest.repository = `https://github.com/${owner}/${repo}`;
  writeFileSync(manifestFile, JSON.stringify(manifest));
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
    if (found && npmArchiveLatest.has(name) && String(found.source ?? '').startsWith('npm:')) {
      const versions = ['1.0.0', '1.1.0', '1.2.0'].map((version) => ({ version, bundle: true, incompatible: false, prerelease: false }));
      return { status: 'listed', versions };
    }
    return { status: 'listed', versions: found ? [{ version: found.latest, bundle: true, incompatible: false, prerelease: false }] : [] };
  },
  async updateBundle(name, version) {
    calls.push(['updateBundle', name, version]);
    const bundle = state.get(name);
    if (!bundle) return { result: { application: 'failed', error: { code: 'missing' } } };
    if (/^https:\/\//i.test(String(bundle.source ?? ''))) {
      return { result: { application: 'failed', error: { code: 'not-updatable' } } };
    }
    bundle.version = version;
    bundle.source = `npm:${bundle.aliasName ?? name}@${version}`;
    syncPackage(bundle);
    if (externalDuringUpdate?.name === name) {
      // Another updater finishes while this install is still in flight. The
      // Host reports the failure of our older attempt, but the disk is ahead.
      const external = externalDuringUpdate;
      externalDuringUpdate = null;
      const fresh = {
        name,
        version: external.version,
        latest: external.version,
        source: `npm:${bundle.aliasName ?? name}@${external.version}`,
        aliasName: bundle.aliasName,
        availability: 'profile',
        enabled: true,
      };
      state.set(name, fresh);
      syncPackage(fresh);
    }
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
    if (failInstallOnce === spec) {
      failInstallOnce = null;
      return { application: 'failed', error: { code: 'fixture-install-failed' } };
    }
    if (/^file:/i.test(String(spec))) {
      const leaf = String(spec).split(/[\\/]/).pop();
      const match = /^dsh-updater-(.+)-(\d[^/]*?)\.tgz$/.exec(leaf);
      assert.ok(match, `fake installBundle received unexpected tarball: ${spec}`);
      const existing = [...state.values()].find(
        (item) => item.name.replace(/[^a-z0-9._-]/gi, '_') === match[1],
      );
      assert.ok(existing, `fake installBundle received tarball for an unknown plugin: ${spec}`);
      existing.version = match[2].replace(/^v(?=\d)/i, '');
      syncPackage(existing);
      return { application: 'applied' };
    }
    if (/^https:\/\//i.test(spec)) {
      const parsed = new URL(spec);
      assert.equal(parsed.hostname, 'registry.npmmirror.com');
      const parts = decodeURIComponent(parsed.pathname).split('/').filter(Boolean);
      const dash = parts.indexOf('-');
      assert.ok(dash > 0 && parts[dash + 1]?.endsWith('.tgz'), 'fake installBundle received unexpected archive');
      const name = parts.slice(0, dash).join('/');
      const leaf = name.includes('/') ? name.split('/').pop() : name;
      const filename = parts[dash + 1];
      const version = filename.slice(leaf.length + 1, -'.tgz'.length);
      const item = { name, version, latest: latestByName.get(name) ?? version, source: spec, aliasName: null, availability: 'profile', enabled: true };
      state.set(name, item);
      syncPackage(item);
      return { application: 'applied' };
    }
    const aliased = /^([^@]+)@npm:(.+)@([^@]+)$/.exec(spec);
    const plain = /^([^@]+)@([^@]+)$/.exec(spec);
    assert.ok(aliased || plain, `fake installBundle received unexpected spec: ${spec}`);
    const [, name, aliasName, version] = aliased ?? [null, plain[1], plain[1], plain[2]];
    const item = { name, version, latest: state.get(name)?.latest ?? latestByName.get(name) ?? version, source: `npm:${aliasName}@${version}`, aliasName, availability: 'profile', enabled: true };
    state.set(name, item);
    syncPackage(item);
    return { application: 'applied' };
  },
  async setBundleEnabled(name, enabled) {
    calls.push(['setBundleEnabled', name, enabled]);
    const bundle = state.get(name);
    if (!bundle) return { application: 'failed', error: { code: 'missing' } };
    bundle.enabled = enabled === true;
    return { application: 'applied' };
  },
  async setPluginEnabled() { return { application: 'applied' }; },
};

const connection = { admit: () => ({}) };
const services = { pluginManager: manager, connection, profileContext: { runtimeVersion: '0.4.0-rc.1' } };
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

  // 17. A Host cancellation after another updater completed the target is a
  // failure verdict, never an "updated" row or history entry — and must not
  // overwrite the complete target with an automatic rollback.
  seed('lambda', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'lambda').to, '1.1.0');
  nextUpdateFault = { name: 'lambda', kind: 'cancelled' };
  out = await action('lambda', 'upgrade');
  assert.equal(out.action.ok, false, JSON.stringify(out.action));
  assert.equal(out.action.status, 'failed', JSON.stringify(out.action));
  assert.match(out.action.error, /取消/);
  assert.match(out.action.error, /已保留/);
  assert.equal(state.get('lambda').version, '1.1.0');
  assert.equal(row(out.report, 'lambda').status, 'failed');
  assert.equal(row(out.report, 'lambda').note, 'update-failed-preserved');
  assert.equal(row(out.report, 'lambda').restorePoints[0].status, 'ready');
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

  // 26. Registry mirror tarballs are recognised only for exact, trusted npm
  // package paths. Sensitive URL parameters are stripped before persistence.
  const archiveBundle = {
    name: '@scope/pkg',
    source: 'https://registry.npmjs.org/@scope%2Fpkg/-/pkg-1.2.3.tgz?token=private',
  };
  assert.deepEqual(internals.npmArchiveSource(archiveBundle), {
    name: '@scope/pkg',
    url: 'https://registry.npmjs.org/@scope%2Fpkg/-/pkg-1.2.3.tgz',
  });
  assert.equal(internals.replacementInstallSpec(archiveBundle, '2.0.0'), '@scope/pkg@2.0.0');
  assert.deepEqual(internals.rollbackSourceInfo(archiveBundle), { kind: 'registry', lookupName: '@scope/pkg' });
  assert.equal(internals.npmArchiveSource({ name: 'pkg', source: 'https://registry.npmmirror.com/pkg/-/pkg-1.0.0.tgz' })?.name, 'pkg');
  for (const bad of [
    'http://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
    'https://user:pass@registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',
    'https://evil.example/pkg/-/pkg-1.0.0.tgz',
    'https://registry.npmjs.org/other/-/pkg-1.0.0.tgz',
    'https://registry.npmjs.org/pkg/-/other-1.0.0.tgz',
    'https://registry.npmjs.org/pkg/-/nested/pkg-1.0.0.tgz',
    'https://registry.npmjs.org/pkg/-/pkg-1.0.0.tar.gz',
    'https://registry.npmjs.org/pkg/-/%E0%A4%A.tgz',
  ]) {
    assert.equal(internals.npmArchiveSource({ name: 'pkg', source: bad }), null, `reject ${bad}`);
  }

  // 27. A current mirror-tarball install is checked against npm without the
  // host manager's listVersions refusal; manual and batch replacement use a
  // guarded remove/install, not the unsupported updateBundle call.
  res = await call('/api/dsh-updater/settings', { autoUpdate: false });
  assert.equal(res.status, 200);
  seedArchive('zeta-archive', '1.0.0', '1.0.0');
  res = await call('/api/dsh-updater/check', {});
  let archiveRow = row(res.body.report, 'zeta-archive');
  assert.equal(archiveRow.category, 'registry');
  assert.equal(archiveRow.status, 'current');
  assert.equal(archiveRow.note, null);
  assert.equal(archiveRow.links.local, false);
  let mark = calls.length;
  out = await action('zeta-archive', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'current');
  assert.equal(calls.slice(mark).some(([kind, name]) => kind === 'removeBundle' && name === 'zeta-archive'), false);

  seedArchive('eta-archive', '1.0.0', '1.2.0');
  res = await call('/api/dsh-updater/check', {});
  archiveRow = row(res.body.report, 'eta-archive');
  assert.equal(archiveRow.to, '1.2.0');
  assert.equal(archiveRow.note, 'auto-update-off');
  mark = calls.length;
  out = await action('eta-archive', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'updated');
  assert.equal(state.get('eta-archive').version, '1.2.0');
  const upgradeCalls = calls.slice(mark);
  assert.equal(upgradeCalls.some(([kind, name]) => kind === 'updateBundle' && name === 'eta-archive'), false);
  assert.equal(upgradeCalls.filter(([kind, name]) => kind === 'removeBundle' && name === 'eta-archive').length, 1);
  assert.equal(upgradeCalls.filter(([kind, spec]) => kind === 'installBundle' && spec === 'eta-archive@1.2.0').length, 1);
  assert.equal(JSON.parse(readFileSync(historyFile, 'utf8')).some((entry) => entry.name === 'eta-archive' && entry.from === '1.0.0' && entry.to === '1.2.0' && entry.kind === 'registry'), true);

  // The replacement leaves a regular npm install behind, so the normal
  // arbitrary-version rollback path can move it again.
  mark = calls.length;
  out = await action('eta-archive', 'rollback', { version: '1.0.0' });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(state.get('eta-archive').version, '1.0.0');
  const rollbackCalls = calls.slice(mark);
  assert.equal(rollbackCalls.some(([kind, spec]) => kind === 'installBundle' && spec === 'eta-archive@1.0.0'), true);

  // 28. If installing the replacement fails, the original mirror URL is put
  // back instead of leaving the plugin removed or converting its source.
  seedArchive('theta-archive', '1.0.0', '1.2.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'theta-archive').to, '1.2.0');
  mark = calls.length;
  failInstallOnce = 'theta-archive@1.2.0';
  out = await action('theta-archive', 'upgrade');
  assert.equal(out.action.ok, false);
  assert.equal(out.action.status, 'failed-restored', JSON.stringify(out.action));
  assert.equal(state.get('theta-archive').version, '1.0.0');
  assert.equal(state.get('theta-archive').source, 'https://registry.npmmirror.com/theta-archive/-/theta-archive-1.0.0.tgz');
  const failedArchiveCalls = calls.slice(mark);
  assert.equal(failedArchiveCalls.some(([kind, spec]) => kind === 'installBundle' && spec === 'https://registry.npmmirror.com/theta-archive/-/theta-archive-1.0.0.tgz'), true);
  assert.equal(row(out.report, 'theta-archive').version ?? row(out.report, 'theta-archive').from, '1.0.0');
  assert.equal(row(out.report, 'theta-archive').note, 'update-failed-restored');

  // 29. Batch upgrade takes the same archive replacement branch.
  seedArchive('iota-archive', '1.0.0', '1.2.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'iota-archive').to, '1.2.0');
  mark = calls.length;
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
  assert.ok(finished, 'archive batch settles');
  assert.equal(finished.upgradeAll.items.find((item) => item.name === 'iota-archive')?.status, 'updated');
  assert.equal(state.get('iota-archive').version, '1.2.0');
  const batchCalls = calls.slice(mark);
  assert.equal(batchCalls.some(([kind, name]) => kind === 'updateBundle' && name === 'iota-archive'), false);
  assert.equal(batchCalls.some(([kind, spec]) => kind === 'installBundle' && spec === 'iota-archive@1.2.0'), true);

  // 30. Background auto-update uses the replacement path as well.
  state.clear();
  seedArchive('lambda-archive', '1.0.0', '1.2.0');
  res = await call('/api/dsh-updater/settings', { autoUpdate: true });
  assert.equal(res.status, 200);
  mark = calls.length;
  res = await call('/api/dsh-updater/check', {});
  assert.equal(res.status, 200);
  assert.equal(state.get('lambda-archive').version, '1.2.0');
  assert.equal(row(res.body.report, 'lambda-archive').status, 'updated');
  const autoCalls = calls.slice(mark);
  assert.equal(autoCalls.some(([kind, name]) => kind === 'updateBundle' && name === 'lambda-archive'), false);
  assert.equal(autoCalls.some(([kind, spec]) => kind === 'installBundle' && spec === 'lambda-archive@1.2.0'), true);

  // 31. An unverifiable local install can be silenced and restored without
  // losing its raw reason. Only current, unfailed unknown rows may be ignored.
  state.clear();
  const privateName = 'private-local';
  const privateItem = {
    name: privateName,
    version: '1.0.0',
    latest: '1.0.0',
    source: 'file:C:/private/private-local',
    aliasName: null,
    availability: 'profile',
    enabled: true,
  };
  state.set(privateName, privateItem);
  syncPackage(privateItem);
  res = await call('/api/dsh-updater/check', {});
  assert.equal(res.status, 200);
  let unknownRow = row(res.body.report, privateName);
  assert.equal(unknownRow.note, 'not-updatable');
  assert.equal(unknownRow.status, 'current');
  assert.deepEqual(res.body.report.settings.ignoredChecks ?? [], []);

  out = await action(privateName, 'ignore-unverified', { version: '9.9.9' });
  assert.equal(out.action.ok, false, 'a different installed version cannot be silenced');
  out = await action('lambda-archive', 'ignore-unverified', { version: '1.2.0' });
  assert.equal(out.action.ok, false, 'a successfully checked version cannot be silenced');
  out = await action(privateName, 'ignore-unverified', { version: '1.0.0' });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.deepEqual(out.report.settings.ignoredChecks, [`${privateName}@1.0.0`]);
  assert.equal(row(out.report, privateName).note, 'not-updatable', 'the underlying reason must stay available');
  assert.equal(row(out.report, privateName).status, 'current', 'silencing must not pretend the row was upgraded or checked');
  assert.deepEqual(
    JSON.parse(readFileSync(join(profile, 'dsh-updater.settings.json'), 'utf8')).ignoredChecks,
    [`${privateName}@1.0.0`],
  );
  res = await call('/api/dsh-updater/check', {});
  unknownRow = row(res.body.report, privateName);
  assert.equal(unknownRow.note, 'not-updatable');
  assert.deepEqual(res.body.report.settings.ignoredChecks, [`${privateName}@1.0.0`], 'the choice survives a new scan');

  out = await action(privateName, 'restore-unverified', { version: '1.0.0' });
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.deepEqual(out.report.settings.ignoredChecks, []);
  assert.equal(row(out.report, privateName).note, 'not-updatable');

  // 32. GitHub release asset download: REST asset API first, browser fallback
  // second, with the GitHub-only redirect allowlist enforced on every hop.
  const apiAsset = {
    name: 'api-first-1.1.0.tgz',
    url: 'https://github.com/itest/api-first/releases/download/v1.1.0/api-first-1.1.0.tgz',
    apiUrl: 'https://api.github.com/repos/itest/api-first/releases/assets/501',
    size: 4,
  };
  assert.equal(trustedGithubAssetApiUrl(apiAsset.apiUrl, 'itest', 'api-first'), true);
  assert.equal(trustedGithubAssetApiUrl(apiAsset.apiUrl, 'other', 'api-first'), false);
  assert.equal(trustedGithubAssetApiUrl(apiAsset.apiUrl, 'itest', 'other'), false);
  assert.equal(trustedGithubAssetApiUrl('http://api.github.com/repos/itest/api-first/releases/assets/501', 'itest', 'api-first'), false);
  assert.equal(trustedGithubAssetApiUrl('https://api.github.com/repos/itest/api-first/releases/assets/501?x=1', 'itest', 'api-first'), false);
  assert.equal(trustedGithubAssetApiUrl('https://api.github.com/repos/itest/api-first/releases/assets/not-a-number', 'itest', 'api-first'), false);
  assert.equal(trustedGithubAssetApiUrl('https://api.github.com/repos/itest/api-first/releases/assets/501#x', 'itest', 'api-first'), false);
  const apiSeen = [];
  const apiFetch = async (url, options = {}) => {
    apiSeen.push(String(url));
    if (String(url) === apiAsset.apiUrl) {
      assert.equal(options.headers?.accept, 'application/octet-stream');
      return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/unit/501' } });
    }
    if (String(url) === 'https://release-assets.githubusercontent.com/unit/501') {
      return new Response(Buffer.from('tgz-api'), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  let fetched = await fetchGithubReleaseAsset(apiAsset, 'itest', 'api-first', apiFetch);
  assert.equal(fetched.via, 'asset-api');
  assert.equal(fetched.bytes.toString(), 'tgz-api');
  assert.deepEqual(apiSeen, [apiAsset.apiUrl, 'https://release-assets.githubusercontent.com/unit/501']);

  const fallbackSeen = [];
  const fallbackFetch = async (url) => {
    fallbackSeen.push(String(url));
    if (String(url) === apiAsset.apiUrl) return new Response('{}', { status: 404 });
    if (String(url) === apiAsset.url) {
      return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/unit/501' } });
    }
    if (String(url) === 'https://objects.githubusercontent.com/unit/501') {
      return new Response(Buffer.from('tgz-page'), { status: 200 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  fetched = await fetchGithubReleaseAsset(apiAsset, 'itest', 'api-first', fallbackFetch);
  assert.equal(fetched.via, 'release-page');
  assert.equal(fetched.bytes.toString(), 'tgz-page');
  assert.deepEqual(fallbackSeen.slice(0, 3), [
    apiAsset.apiUrl,
    apiAsset.url,
    'https://objects.githubusercontent.com/unit/501',
  ]);
  await assert.rejects(
    fetchGithubReleaseAsset(apiAsset, 'itest', 'api-first', async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/asset.tgz' } })),
    /release download was redirected away from GitHub/,
  );
  await assert.rejects(
    fetchGithubReleaseAsset(apiAsset, 'itest', 'api-first', async (url) => (
      String(url) === apiAsset.apiUrl
        ? new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response('not found', { status: 404 })
    )),
    /JSON instead of the package/,
  );
  await assert.rejects(
    fetchGithubReleaseAsset({ ...apiAsset, url: 'https://evil.example/api-first-1.1.0.tgz' }, 'itest', 'api-first', async () => {
      throw new Error('offline');
    }),
    /not hosted by GitHub/,
  );
  await assert.rejects(
    fetchGithubReleaseAsset(apiAsset, 'itest', 'api-first', async () => new Response('x', { status: 200, headers: { 'content-length': String(81 * 1024 * 1024) } })),
    /too large/,
  );

  // 33. A manual GitHub upgrade downloads through the asset API, and still uses
  // the browser asset URL when the API endpoint fails.
  await call('/api/dsh-updater/settings', { autoUpdate: false });
  state.clear();
  seedGithub('github-api-first', '1.0.0', 'itest', 'api-first');
  res = await call('/api/dsh-updater/check', {});
  let ghRow = row(res.body.report, 'github-api-first');
  assert.equal(ghRow.source, 'github:itest/api-first');
  assert.equal(ghRow.to, '1.1.0');
  githubUrls.length = 0;
  mark = calls.length;
  out = await action('github-api-first', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'updated');
  assert.equal(state.get('github-api-first').version, '1.1.0');
  assert.ok(calls.slice(mark).some(([kind, spec]) => kind === 'installBundle' && /^file:.*dsh-updater-github-api-first-1\.1\.0\.tgz$/.test(spec)));
  assert.ok(githubUrls.includes('https://api.github.com/repos/itest/api-first/releases/assets/501'));
  assert.ok(githubUrls.includes('https://release-assets.githubusercontent.com/itest/501'));
  assert.equal(githubUrls.includes('https://github.com/itest/api-first/releases/download/v1.1.0/api-first-1.1.0.tgz'), false);

  seedGithub('github-browser', '1.0.0', 'itest', 'browser-fallback');
  res = await call('/api/dsh-updater/check', {});
  ghRow = row(res.body.report, 'github-browser');
  assert.equal(ghRow.source, 'github:itest/browser-fallback');
  assert.equal(ghRow.to, '1.1.0');
  githubUrls.length = 0;
  out = await action('github-browser', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'updated');
  assert.equal(state.get('github-browser').version, '1.1.0');
  assert.ok(githubUrls.includes('https://api.github.com/repos/itest/browser-fallback/releases/assets/502'));
  assert.ok(githubUrls.includes('https://github.com/itest/browser-fallback/releases/download/v1.1.0/browser-fallback-1.1.0.tgz'));
  assert.ok(githubUrls.includes('https://objects.githubusercontent.com/itest/502'));

  // 34. A stale listBundles() snapshot must not refuse a checkpoint or install
  // over a version that another updater already reached.
  await call('/api/dsh-updater/settings', { autoUpdate: true });
  state.clear();
  seed('stale-auto', '0.5.235', '0.5.237');
  syncPackage({ name: 'stale-auto', version: '0.5.237' });
  mark = calls.length;
  res = await call('/api/dsh-updater/check', {});
  let staleRow = row(res.body.report, 'stale-auto');
  assert.equal(staleRow.from, '0.5.237');
  assert.equal(staleRow.to, '0.5.237');
  assert.equal(staleRow.status, 'current');
  assert.equal(staleRow.note, 'updated-externally');
  assert.equal(calls.slice(mark).some(([kind, name]) => kind === 'updateBundle' && name === 'stale-auto'), false);
  assert.equal(res.body.report.errors.some((error) => /不一致/.test(error.message ?? '')), false);
  assert.equal(state.get('stale-auto').version, '0.5.235', 'fixture still models a stale snapshot');

  await call('/api/dsh-updater/settings', { autoUpdate: false });
  mark = calls.length;
  out = await action('stale-auto', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'current');
  assert.equal(out.action.version, '0.5.237');
  assert.equal(calls.slice(mark).some(([kind, name]) => kind === 'updateBundle' && name === 'stale-auto'), false);
  assert.equal(row(out.report, 'stale-auto').note, 'updated-externally');
  assert.equal(row(out.report, 'stale-auto').from, '0.5.237');

  // 35. When an external updater installs a newer version while our install
  // fails, the old checkpoint must not roll that newer version back.
  state.clear();
  seed('race-forward', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'race-forward').to, '1.1.0');
  externalDuringUpdate = { name: 'race-forward', version: '1.2.0' };
  nextUpdateFault = { name: 'race-forward', kind: 'failed' };
  mark = calls.length;
  out = await action('race-forward', 'upgrade');
  assert.equal(out.action.ok, true, JSON.stringify(out.action));
  assert.equal(out.action.status, 'current');
  assert.equal(out.action.version, '1.2.0');
  assert.equal(state.get('race-forward').version, '1.2.0');
  assert.equal(row(out.report, 'race-forward').status, 'current');
  assert.equal(row(out.report, 'race-forward').to, '1.2.0');
  assert.equal(row(out.report, 'race-forward').note, 'updated-externally');
  assert.equal(calls.slice(mark).some(([kind, name]) => kind === 'removeBundle' && name === 'race-forward'), false);

  // 36. Batch upgrade reconciles a stale row.to with the manifest already on
  // disk instead of downgrading the package.
  state.clear();
  seed('batch-stale', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'batch-stale').to, '1.1.0');
  syncPackage({ name: 'batch-stale', version: '1.1.0' });
  mark = calls.length;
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
  assert.ok(finished, 'stale batch settles');
  let batchItem = finished.upgradeAll.items.find((item) => item.name === 'batch-stale');
  assert.equal(batchItem?.status, 'current', JSON.stringify(finished.upgradeAll.items));
  assert.equal(batchItem?.to, '1.1.0');
  assert.equal(calls.slice(mark).some(([kind, name]) => kind === 'updateBundle' && name === 'batch-stale'), false);
  assert.equal(row(finished, 'batch-stale').note, 'updated-externally');
  assert.equal(row(finished, 'batch-stale').from, '1.1.0');

  // 37. The same external-ahead protection applies inside a batch failure.
  state.clear();
  seed('batch-race', '1.0.0', '1.1.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'batch-race').to, '1.1.0');
  externalDuringUpdate = { name: 'batch-race', version: '1.2.0' };
  nextUpdateFault = { name: 'batch-race', kind: 'failed' };
  mark = calls.length;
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
  assert.ok(finished, 'external-ahead batch settles');
  batchItem = finished.upgradeAll.items.find((item) => item.name === 'batch-race');
  assert.equal(batchItem?.status, 'current', JSON.stringify(finished.upgradeAll.items));
  assert.equal(batchItem?.to, '1.2.0');
  assert.equal(state.get('batch-race').version, '1.2.0');
  assert.equal(row(finished, 'batch-race').note, 'updated-externally');
  assert.equal(calls.slice(mark).some(([kind, name]) => kind === 'removeBundle' && name === 'batch-race'), false);

  // 38. Background auto-update follows the same rule after an external install.
  await call('/api/dsh-updater/settings', { autoUpdate: true });
  state.clear();
  seed('auto-race', '1.0.0', '1.1.0');
  externalDuringUpdate = { name: 'auto-race', version: '1.2.0' };
  nextUpdateFault = { name: 'auto-race', kind: 'failed' };
  res = await call('/api/dsh-updater/check', {});
  const autoRow = row(res.body.report, 'auto-race');
  assert.equal(autoRow.status, 'current');
  assert.equal(autoRow.to, '1.2.0');
  assert.equal(autoRow.note, 'updated-externally');
  assert.equal(state.get('auto-race').version, '1.2.0');
  assert.equal(res.body.report.errors.some((error) => /auto-race/.test(error.message ?? '')), false);
  await call('/api/dsh-updater/settings', { autoUpdate: false });

  // 39. Every profile bundle can be disabled and enabled through the switch.
  state.clear();
  seed('toggle-me', '1.0.0', '1.0.0');
  res = await call('/api/dsh-updater/check', {});
  assert.equal(row(res.body.report, 'toggle-me').enabled, true);
  mark = calls.length;
  let toggled = await action('toggle-me', 'set-enabled', { enabled: false });
  assert.equal(toggled.action.ok, true, JSON.stringify(toggled.action));
  assert.equal(toggled.action.status, 'disabled');
  assert.equal(toggled.action.enabled, false);
  assert.equal(state.get('toggle-me').enabled, false);
  assert.equal(row(toggled.report, 'toggle-me').enabled, false);
  assert.equal(calls.slice(mark).some(([kind, name, enabled]) => kind === 'setBundleEnabled' && name === 'toggle-me' && enabled === false), true);
  toggled = await action('toggle-me', 'set-enabled', { enabled: true });
  assert.equal(toggled.action.ok, true, JSON.stringify(toggled.action));
  assert.equal(toggled.action.status, 'enabled');
  assert.equal(toggled.action.enabled, true);
  assert.equal(state.get('toggle-me').enabled, true);
  assert.equal(row(toggled.report, 'toggle-me').enabled, true);
  const invalidToggle = await action('toggle-me', 'set-enabled', { enabled: 'no' });
  assert.equal(invalidToggle.action.ok, false);
  assert.equal(invalidToggle.action.status, 'invalid-request');

  console.log('PASS backend 39 scenarios: compatibility, holds, alias, history guards, verified restore points, failed-update recovery, manual restore, physical fallback, verified batch recovery, cooperative cancel, cancellation semantics, damaged-install recovery, declaration drift, history backup, protected oldest restore point, serialized check/source retries, live-task route guards, malformed source lists, incompatible refusals, bucket counts, restore history retention, interrupted staging cleanup, batch incompatible skips, npm archive URL validation/current checking, guarded replacement and rollback, original-URL rollback on failure, archive batch upgrade and background auto-update, unverified-state ignore and restore, GitHub release asset API fallback, stale snapshot reconciliation, external-ahead no rollback, plugin enable switch');
} finally {
  globalThis.fetch = realFetch;
  rmSync(profile, { recursive: true, force: true });
}
