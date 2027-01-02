import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCheckpoint, safeSpec, setCheckpointStatus } from '../lib/checkpoints.js';

// Isolate every path the updater can write. This test never talks to npm: all
// registry and GitHub responses are deterministic local fakes.
const profile = mkdtempSync(join(tmpdir(), 'dshu-hardening-'));
const dshHome = mkdtempSync(join(tmpdir(), 'dshu-home-'));
const outside = mkdtempSync(join(tmpdir(), 'dshu-outside-'));
process.env.DSH_PROFILE_DIR = profile;
process.env.DSH_HOME = dshHome;
process.env.DSH_INSTALL_DIR = join(profile, 'host');
mkdirSync(process.env.DSH_INSTALL_DIR, { recursive: true });
writeFileSync(join(process.env.DSH_INSTALL_DIR, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.4.0-rc.1' }));
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (String(url) === 'https://registry.npmjs.org/dsh-panel-updater/latest') {
    return new Response(JSON.stringify({ name: 'dsh-panel-updater', version: '1.3.0' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return realFetch(url, options);
};

const { apply, internals } = await import(new URL('../lib/index.js', import.meta.url).href);

// ------------------------------------------------------------------ helpers --
try {
  // Arbitrary local paths, unsupported protocols and embedded credentials can
  // never cross the import/account boundary. Official aliases remain portable.
  for (const bad of [
    'file:C:/Windows/win.ini',
    'pkg@file:C:/Windows/win.ini',
    'link:C:/tmp/pkg',
    'pkg@link:C:/tmp/pkg',
    'pkg@npm:',
    'http://example.com/pkg.tgz',
    'https://user:secret@github.com/acme/pkg.tgz',
    'git+https://user:secret@github.com/acme/pkg.git',
    'https://github.com/acme/pkg.tgz?token=secret',
    'git+https://github.com/acme/pkg.git?access_token=secret#main',
    'pkg@../../outside',
    'pkg@1.0.0\nother',
  ]) {
    assert.equal(internals.installableSpec(bad), false, `must reject: ${bad}`);
  }
  for (const good of [
    'pkg@1.2.3',
    '@scope/pkg@2.0.0-rc.1',
    'npm:@scope/pkg@2.0.0',
    'alias@npm:@scope/pkg@2.0.0',
    'pkg@npm:left-pad',
    'pkg@npm:left-pad@latest',
    'git+https://github.com/acme/pkg.git#main',
    'git+ssh://git@github.com/acme/pkg.git',
    'git@github.com:acme/pkg.git',
    'https://github.com/acme/pkg/releases/download/v1/pkg.tgz',
    'https://github.com/acme/pkg.tgz?email=team@example.com&download=1',
  ]) {
    assert.equal(internals.installableSpec(good), true, `must accept: ${good}`);
  }
  assert.equal(internals.portableInstallSpec('evil', null, 'evil@file:C:/Windows/win.ini'), null);
  assert.equal(internals.portableInstallSpec('evil', { kind: 'registry', spec: 'file:C:/Windows/win.ini' }, null), null);
  assert.equal(
    internals.portableInstallSpec('alias-pkg', { kind: 'registry', spec: 'npm:@scope/real@1.0.0' }, null),
    'alias-pkg@npm:@scope/real@1.0.0',
  );
  assert.equal(internals.portableInstallSpec('@scope/real', { kind: 'registry', spec: 'npm:@scope/real@1.0.0' }, null), 'npm:@scope/real@1.0.0');
  assert.equal(
    internals.portableInstallSpec('ssh-pkg', { kind: 'git', spec: 'git+ssh://git@github.com/acme/pkg.git' }, null),
    'git+ssh://git@github.com/acme/pkg.git',
  );
  assert.equal(safeSpec('git+ssh://git@github.com/acme/pkg.git'), 'git+ssh://git@github.com/acme/pkg.git');
  assert.equal(safeSpec('https://github.com/acme/pkg.tgz?xcode=1&barcode=2&postcode=3&monkey=4&token=secret'), 'https://github.com/acme/pkg.tgz?xcode=1&barcode=2&postcode=3&monkey=4');

  // Git credentials never leak into a portable remote spec.
  for (const secretSpec of [
    'git+https://user:super-secret@github.com/acme/pkg.git#main',
    'git+ssh://alice:super-secret@github.com/acme/pkg.git',
    'https://user:super-secret@github.com/acme/pkg/archive/refs/tags/v1.0.0.tgz',
    'https://github.com/acme/pkg/archive/v1.0.0.tgz?token=query-secret&download=1',
    'git+https://github.com/acme/pkg.git?private_token=query-secret#main',
    'https://github.com/acme/pkg/releases/x.tgz?X-Amz-Credential=amz-secret&X-Amz-Signature=amz-secret',
    'git+https://github.com/acme/pkg.git#oauth_token=fragment-secret&ref=main',
  ]) {
    const remote = internals.resolveRemoteSpec({ name: 'secret-pkg', source: secretSpec, version: '1.0.0', availability: 'profile' }, new Map(), null);
    assert.ok(remote && remote.spec, `credentialed source should still resolve safely: ${secretSpec}`);
    assert.equal(remote.spec.includes('super-secret'), false, 'access token leaked into remote.spec');
    assert.equal(remote.spec.includes('query-secret'), false, 'query token leaked into remote.spec');
    assert.equal(remote.spec.includes('amz-secret'), false, 'signed URL credential leaked into remote.spec');
    assert.equal(remote.spec.includes('fragment-secret'), false, 'fragment token leaked into remote.spec');
  }
  assert.equal(safeSpec('git+https://github.com/acme/pkg.git#token=x&ref=main'), 'git+https://github.com/acme/pkg.git#ref=main');
  assert.equal(safeSpec('https://github.com/acme/pkg.tgz?token=x&color=blue'), 'https://github.com/acme/pkg.tgz?color=blue');
  const link = internals.buildLinks(
    { name: 'secret-pkg', source: 'https://github.com/acme/pkg.tgz?token=query-secret&download=1', availability: 'profile' },
    null,
  );
  assert.equal(JSON.stringify(link).includes('query-secret'), false, 'visible source URL leaked a query token');
  assert.match(link.source, /^https:\/\/github\.com\/acme\/pkg\.tgz\?download=1$/);

  // GitHub's release redirector may hop to its own asset hosts, never arbitrary
  // hosts. A hostile Location is rejected before the second fetch.
  await assert.rejects(
    internals.fetchTrustedRelease('https://github.com/acme/pkg/releases/download/v1/pkg.tgz', async () =>
      new Response(null, { status: 302, headers: { location: 'https://evil.example/pkg.tgz' } }),
    ),
    /redirected away from GitHub/,
  );
  let fetched = 0;
  const redirected = await internals.fetchTrustedRelease(
    'https://github.com/acme/pkg/releases/download/v1/pkg.tgz',
    async (url) => {
      fetched += 1;
      if (fetched === 1) return new Response(null, { status: 302, headers: { location: 'https://objects.githubusercontent.com/asset' } });
      assert.equal(url, 'https://objects.githubusercontent.com/asset');
      return new Response('asset', { status: 200 });
    },
  );
  assert.equal(await redirected.text(), 'asset');
  assert.equal(fetched, 2);

  // A junction inside an allowed root must not expose a file outside it.
  const root = join(profile, 'allowed');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'inside.txt'), 'ok');
  writeFileSync(join(outside, 'secret.txt'), 'secret');
  const junction = join(root, 'escape');
  symlinkSync(outside, junction, 'junction');
  assert.equal(internals.revealAllowed(join(root, 'inside.txt'), [root]), true);
  assert.equal(internals.revealAllowed(join(junction, 'secret.txt'), [root]), false);
} catch (error) {
  console.error('helper tests failed');
  throw error;
}

// ---------------------------------------------------------- isolated host --
const settingsFile = join(profile, 'dsh-updater.settings.json');
writeFileSync(
  settingsFile,
  JSON.stringify({ autoCheck: false, autoUpdate: false, checkOnStartup: false, intervalMinutes: 120, ignored: [], ignoredVersions: [] }),
);
const routes = new Map();
const calls = [];
const state = new Map();
let updateDelayMs = 0;

function syncPackage(item) {
  const dir = join(profile, 'node_modules', ...item.name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: item.name, version: item.version, dsh: { bundle: {} } }));
  if (item.extraManifest) writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...item.extraManifest, name: item.name, version: item.version }));
  writeFileSync(join(dir, 'index.js'), `export const version = ${JSON.stringify(item.version)};\n`);
}
function seed(name, version, latest, source = `npm:${name}@${version}`) {
  const item = { name, version, latest, source, availability: 'profile', enabled: true };
  state.set(name, item);
  syncPackage(item);
  return item;
}
seed('dsh-panel-updater', '1.1.0', '1.3.0');
seed('slow-pkg', '1.0.0', '2.0.0');
seed('git-secret', '1.0.0', '1.0.0', 'git+https://user:super-secret@github.com/acme/git-secret.git#main');
const portableLocal = seed('file-portable', '1.0.0', '1.0.0', 'file:C:/Users/private/file-portable-1.0.0.tgz');
portableLocal.extraManifest = {
  name: 'file-portable',
  version: '1.0.0',
  dsh: { bundle: {}, compatibility: { profiles: ['web'] } },
  repository: 'https://github.com/acme/file-portable',
};
syncPackage(portableLocal);

const manager = {
  async listBundles() {
    return [...state.values()].map((item) => ({ ...item }));
  },
  async listPlugins() {
    return [];
  },
  async listVersions(name) {
    const found = state.get(name);
    return { status: 'listed', versions: found ? [{ version: found.latest, bundle: true, incompatible: false, prerelease: false }] : [] };
  },
  async updateBundle(name, version) {
    calls.push(['updateBundle', name, version]);
    if (updateDelayMs) await new Promise((resolveDelay) => setTimeout(resolveDelay, updateDelayMs));
    const item = state.get(name);
    if (!item) return { result: { application: 'failed', error: { code: 'missing' } } };
    item.version = version;
    item.source = `npm:${name}@${version}`;
    syncPackage(item);
    return { result: { application: 'applied' } };
  },
  async installBundle(spec) {
    calls.push(['installBundle', spec]);
    return { application: 'applied' };
  },
  async removeBundle(name) {
    calls.push(['removeBundle', name]);
    return { application: 'applied' };
  },
  async setBundleEnabled() {
    return { application: 'applied' };
  },
  async setPluginEnabled() {
    return { application: 'applied' };
  },
};
const deepseekAccount = {
  async getState() {
    return { status: 'credential-stored' };
  },
  async getDeviceIdentity() {
    return { userId: 'audit-user', deviceId: 'audit-device' };
  },
};
const connection = { admit: () => ({}) };
const services = { pluginManager: manager, deepseekAccount, connection };
const ctx = {
  get: (name) => services[name],
  inject: (names, callback) => {
    if (names.includes('webServer')) {
      callback({
        webServer: {
          register(def) {
            routes.set(def.path, def.handler);
            return () => {};
          },
        },
        effect: (factory) => factory(),
        get: (name) => services[name],
      });
      return () => {};
    }
    if (names.includes('connection')) {
      return callback({ connection, authentication: {}, get: (name) => (name === 'connection' ? connection : undefined) });
    }
    return () => {};
  },
  effect: (factory) => {
    factory();
  },
};
apply(ctx);

function requestFor(path, { method = 'GET', rawBody = null } = {}) {
  const req = new EventEmitter();
  Object.assign(req, {
    method,
    url: path,
    headers: { host: '127.0.0.1:9' },
    socket: { encrypted: false },
    resume() {},
    pause() {},
  });
  const output = { status: 0, text: '' };
  const res = {
    writeHead(code) {
      output.status = code;
    },
    end(text = '') {
      output.text += text;
    },
  };
  return { req, res, output };
}

async function call(path, { method = 'GET', body, raw } = {}) {
  const handler = routes.get(path);
  assert.ok(handler, `missing route ${path}`);
  const pendingReq = requestFor(path, { method });
  const started = Promise.resolve(handler(pendingReq.req, pendingReq.res));
  if (raw !== undefined) {
    pendingReq.req.emit('data', Buffer.from(raw));
    pendingReq.req.emit('end');
  } else if (body !== undefined) {
    pendingReq.req.emit('data', Buffer.from(JSON.stringify(body)));
    pendingReq.req.emit('end');
  }
  await started;
  return {
    status: pendingReq.output.status,
    body: pendingReq.output.text ? JSON.parse(pendingReq.output.text) : null,
  };
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function waitFor(predicate, label, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(25);
  }
  assert.fail(`timed out waiting for ${label}`);
}

try {
  // H1: a consumed activation failure for the already-installed target must not
  // latch the updater in a failed state forever. A newer candidate is offered.
  writeFileSync(
    join(profile, 'dsh-updater-self-update.json'),
    JSON.stringify({ from: '1.0.0', to: '1.1.0', at: Date.now(), phase: 'failed', application: 'failed', error: 'activation failed', consumed: true }),
  );
  let res = await call('/api/dsh-updater/check', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  let panel = res.body.report.plugins.find((item) => item.name === 'dsh-panel-updater');
  assert.equal(panel.from, '1.1.0');
  assert.equal(panel.to, '1.3.0');
  assert.notEqual(panel.note, 'self-update-failed');
  assert.equal(res.body.report.errors.filter((item) => item.stage === 'self-update').length, 0);
  assert.equal(JSON.parse(readFileSync(join(profile, 'dsh-updater-self-update.json'), 'utf8')).consumed, true);

  // M3: account snapshot and normal export omit credentials from Git remotes.
  res = await call('/api/dsh-updater/account/save', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  const accountFile = join(dshHome, 'updater-sync', 'audit-user', 'setup.json');
  const saved = readFileSync(accountFile, 'utf8');
  assert.equal(saved.includes('super-secret'), false, 'account snapshot leaked a credential');
  assert.match(saved, /github\.com\/acme\/git-secret\.git/);
  assert.equal(saved.includes('git-secret'), true);
  const exported = await call('/api/dsh-updater/export');
  assert.equal(exported.status, 200);
  assert.equal(JSON.stringify(exported.body).includes('super-secret'), false, 'portable export leaked a credential');
  const portableRow = exported.body.document.plugins.find((item) => item.name === 'file-portable');
  assert.equal(portableRow.remote?.spec, 'git+https://github.com/acme/file-portable.git');
  assert.deepEqual(portableRow.platform?.profiles, ['web']);

  // M1: even a hand-edited snapshot cannot turn remote.spec into local file: or
  // lose an alias identity. Preview stays safe and portable aliases survive.
  writeFileSync(
    accountFile,
    JSON.stringify({
      format: 'dsh-updater/sync',
      version: 2,
      exportedAt: Date.now(),
      plugins: [
        { name: 'evil-file', version: '1.0.0', spec: 'evil-file', category: 'registry', remote: { kind: 'registry', spec: 'file:C:/Windows/win.ini' } },
        { name: 'alias-pkg', version: '1.0.0', spec: 'alias-pkg', category: 'registry', remote: { kind: 'registry', spec: 'npm:@scope/real@1.0.0' } },
      ],
    }),
  );
  res = await call('/api/dsh-updater/account/preview');
  assert.equal(res.status, 200);
  const evil = res.body.items.find((item) => item.name === 'evil-file');
  const alias = res.body.items.find((item) => item.name === 'alias-pkg');
  assert.equal(evil.portable, false);
  assert.equal(evil.installSpec, null);
  assert.equal(alias.portable, true);
  assert.equal(alias.installSpec, 'alias-pkg@npm:@scope/real@1.0.0');

  // M2: import drops file specs and preserves valid aliases/versioned packages.
  calls.length = 0;
  res = await call('/api/dsh-updater/import', {
    method: 'POST',
    body: {
      document: {
        format: 'dsh-updater/sync',
        version: 1,
        plugins: [
          { name: 'sneak-file', spec: 'sneak-file@file:C:/Windows/win.ini' },
          { name: 'alias-import', spec: 'alias-import@npm:@scope/real@1.0.0' },
          { name: 'plain-import', spec: 'plain-import@3.4.5' },
          {
            name: 'remote-import',
            spec: 'remote-import@file:C:/Windows/win.ini',
            remote: { kind: 'git', spec: 'git+ssh://git@github.com/acme/remote-import.git' },
          },
          {
            name: 'remote-alias',
            spec: 'remote-alias@file:C:/Windows/win.ini',
            remote: { kind: 'registry', spec: 'npm:@scope/real@1.0.0' },
          },
        ],
      },
    },
  });
  assert.equal(res.status, 202);
  await waitFor(async () => {
    const status = await call('/api/dsh-updater/status');
    return status.body.report.sync && status.body.report.sync.running === false ? status.body.report.sync : null;
  }, 'import finish');
  assert.deepEqual(calls.filter((item) => item[0] === 'installBundle').map((item) => item[1]), [
    'alias-import@npm:@scope/real@1.0.0',
    'plain-import@3.4.5',
    'git+ssh://git@github.com/acme/remote-import.git',
    'remote-alias@npm:@scope/real@1.0.0',
  ]);
  assert.equal(JSON.stringify(calls).includes('win.ini'), false);

  // L6: body routes that only read state reject mutating verbs.
  for (const path of [
    '/api/dsh-updater/status',
    '/api/dsh-updater/export',
    '/api/dsh-updater/account',
    '/api/dsh-updater/account/preview',
  ]) {
    res = await call(path, { method: 'POST', body: {} });
    assert.equal(res.status, 405, `${path} must reject POST`);
  }

  // Request hardening: an oversized body and an explicitly aborted request both
  // settle with a bounded error instead of hanging or throwing.
  res = await call('/api/dsh-updater/settings', { method: 'POST', raw: 'x'.repeat(600 * 1024) });
  assert.equal(res.status, 413);
  res = await call('/api/dsh-updater/settings', { method: 'POST', raw: 'null' });
  assert.equal(res.status, 400);
  const aborted = requestFor('/api/dsh-updater/settings', { method: 'POST' });
  const abortedPending = Promise.resolve(routes.get('/api/dsh-updater/settings')(aborted.req, aborted.res));
  aborted.req.emit('aborted');
  await Promise.race([
    abortedPending,
    sleep(1_000).then(() => assert.fail('aborted request handler hung')),
  ]);
  assert.equal(aborted.output.status, 400);

  // L4: a panel check arriving during a batch must not reset the batch report.
  updateDelayMs = 700;
  res = await call('/api/dsh-updater/upgrade-all', { method: 'POST', body: {} });
  assert.equal(res.status, 202);
  await waitFor(async () => {
    const status = await call('/api/dsh-updater/status');
    return status.body.report.upgradeAll && status.body.report.upgradeAll.running;
  }, 'batch start');
  const checkStarted = Date.now();
  res = await call('/api/dsh-updater/check', { method: 'POST', body: {} });
  assert.equal(res.status, 200);
  assert.ok(Date.now() - checkStarted < 600, 'check should return immediately while a batch is running');
  assert.equal(res.body.report.upgradeAll.running, true);
  assert.ok(res.body.report.plugins.some((item) => item.name === 'slow-pkg'));
  await waitFor(async () => {
    const status = await call('/api/dsh-updater/status');
    return status.body.report.upgradeAll && status.body.report.upgradeAll.running === false;
  }, 'batch finish');
  assert.equal(state.get('slow-pkg').version, '2.0.0');
  // The check requested during the batch was queued, not dropped: after the
  // package lock is released it runs one fresh cycle that finishes after the batch.
  await waitFor(async () => {
    const status = await call('/api/dsh-updater/status');
    const r = status.body.report;
    return r.running === false && r.upgradeAll && r.upgradeAll.running === false
      && r.finishedAt >= r.upgradeAll.finishedAt
      && r.plugins.some((item) => item.name === 'slow-pkg' && item.from === '2.0.0');
  }, 'queued check after batch');
  updateDelayMs = 0;

  // L5: a failed settings write must not lie with HTTP 200 nor leave temp files.
  const originalSettings = readFileSync(settingsFile, 'utf8');
  unlinkSync(settingsFile);
  mkdirSync(settingsFile);
  res = await call('/api/dsh-updater/settings', { method: 'POST', body: { autoUpdate: true } });
  assert.equal(res.status, 500);
  assert.equal(res.body.ok, false);
  assert.match(res.body.error, /设置保存失败/);
  assert.notEqual(res.body.report?.settings?.autoUpdate, true);
  assert.equal(readdirSync(profile).some((name) => name.includes('.tmp.')), false, 'failed save left a temporary file');
  rmSync(settingsFile, { recursive: true, force: true });
  writeFileSync(settingsFile, originalSettings);

  // A partially restored checkpoint needs an explicit force flag through the
  // actual action route, not only at the checkpoint module boundary.
  const protectedPoint = await createCheckpoint({
    profileDir: profile,
    name: 'slow-pkg',
    expectedFrom: '2.0.0',
    to: '2.0.0',
    action: 'update',
  });
  await setCheckpointStatus(profile, protectedPoint.id, 'needs-recovery');
  res = await call('/api/dsh-updater/action', {
    method: 'POST',
    body: { name: 'slow-pkg', action: 'delete-restore', id: protectedPoint.id },
  });
  assert.equal(res.body.action.ok, false, 'needs-recovery checkpoint deletion must require force');
  assert.equal(existsSync(join(profile, 'dsh-updater-checkpoints', protectedPoint.id)), true);
  res = await call('/api/dsh-updater/action', {
    method: 'POST',
    body: { name: 'slow-pkg', action: 'delete-restore', id: protectedPoint.id, force: true },
  });
  assert.equal(res.body.action.ok, true, 'explicit force should delete an abandoned checkpoint');
  assert.equal(existsSync(join(profile, 'dsh-updater-checkpoints', protectedPoint.id)), false);

  console.log('PASS security hardening: spec validation, alias preservation, credentials, redirects, junction, self-update latch, snapshot/import, request bounds, batch concurrency, atomic settings, protected checkpoint deletion');
} finally {
  rmSync(profile, { recursive: true, force: true });
  rmSync(dshHome, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}
