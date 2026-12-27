import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mode = process.argv[2] ?? 'new';
const profile = mkdtempSync(join(tmpdir(), `dshu-compat-${mode}-`));
const source = fileURLToPath(new URL('../lib/index.js', import.meta.url));
process.env.DSH_PROFILE_DIR = profile;
delete process.env.DSH_INSTALL_DIR;
writeFileSync(join(profile, 'dsh-updater.settings.json'), JSON.stringify({
  autoCheck: false, autoUpdate: false, checkOnStartup: false, intervalMinutes: 120, ignored: [], ignoredVersions: [],
}));

const { apply, internals } = await import(`${pathToFileURL(source).href}?compat=${mode}=${Date.now()}`);
const alphaDir = join(profile, 'node_modules', 'alpha');
mkdirSync(alphaDir, { recursive: true });
writeFileSync(join(alphaDir, 'package.json'), JSON.stringify({
  name: 'alpha', version: '1.0.0', engines: { dsh: '>=0.4.0-rc.1' }, dsh: { bundle: {} },
}));

const routes = new Map();
const injected = [];
const mutations = [];
const connection = { admit: () => ({}) };
const legacyAuth = {};
const colonAuth = {};
const manager = {
  async listBundles() {
    return [{ name: 'alpha', version: '1.0.0', source: 'npm:alpha@1.0.0', availability: 'profile', enabled: true }];
  },
};
const services = {
  pluginManager: manager,
  connection,
  ...(mode === 'new' ? { 'connection:authentication': colonAuth } : { 'connection.authentication': legacyAuth }),
  profileContext: { runtimeVersion: '0.4.0-rc.1' },
};
for (const method of ['updateBundle', 'installBundle', 'removeBundle', 'setBundleEnabled', 'setPluginEnabled', 'listPlugins', 'listVersions']) {
  assert.equal(manager[method], undefined);
}

const ctx = {
  get(name) { return services[name]; },
  inject(names, callback) {
    injected.push([...names]);
    if (names.includes('webServer')) {
      return callback({
        webServer: { register(def) { routes.set(def.path, def.handler); return () => {}; } },
        effect(factory) { return factory(); },
        get(name) { return services[name]; },
      });
    }
    if (names.includes('connection')) {
      return callback({ connection, get(name) { return services[name]; }, effect(factory) { return factory(); } });
    }
    return () => {};
  },
  effect(factory) { return factory(); },
};

apply(ctx);

const capabilityScope = injected.find((names) => names.includes('connection'));
assert.ok(capabilityScope, 'auth scope was injected');
if (mode === 'new') {
  assert.deepEqual(capabilityScope, ['connection', 'connection:authentication']);
  assert.equal(capabilityScope.includes('connection.authentication'), false);
} else {
  assert.deepEqual(capabilityScope, ['connection', 'connection.authentication']);
  assert.equal(capabilityScope.includes('connection:authentication'), false);
}

const caps = internals.probeCapabilities(ctx);
assert.equal(caps.dsh, '0.4.0-rc.1');
assert.equal(caps.pluginManager.available, true);
assert.equal(caps.pluginManager.methods.listBundles, true);
for (const method of ['listVersions', 'updateBundle', 'installBundle', 'removeBundle', 'setBundleEnabled', 'setPluginEnabled', 'listPlugins']) {
  assert.equal(caps.pluginManager.methods[method], false, `${method} detected as unavailable`);
  assert.ok(caps.pluginManager.missing.includes(method));
}
assert.equal(internals.harnessVersion(ctx), '0.4.0-rc.1');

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

try {
  const checked = await call('/api/dsh-updater/check', {});
  assert.equal(checked.status, 200);
  const report = checked.body.report;
  assert.equal(report.runtime.hostVersion, '0.4.0-rc.1');
  assert.equal(report.runtime.capabilities.dsh, '0.4.0-rc.1');
  assert.equal(report.runtime.capabilities.pluginManager.missing.includes('updateBundle'), true);
  assert.equal(report.plugins[0].note, 'api-unavailable');
  assert.ok(report.errors.some((entry) => entry.stage === 'compatibility' && entry.target === 'pluginManager.listPlugins'));
  assert.ok(report.errors.some((entry) => entry.stage === 'compatibility' && entry.target === 'pluginManager.actions'
    && entry.message.includes('updateBundle') && entry.message.includes('removeBundle')));

  const messages = [];
  for (const [name, action, extra] of [
    ['alpha', 'upgrade', {}],
    ['alpha', 'rollback', { version: '0.9.0' }],
    ['alpha', 'install-deps', {}],
    ['alpha', 'uninstall', { confirm: true }],
    ['alpha', 'repair', {}],
  ]) {
    const result = await call('/api/dsh-updater/action', { name, action, ...extra });
    assert.equal(result.body.action.status, 'unsupported', `${action} is blocked`);
    assert.equal(result.body.action.ok, false);
    assert.equal(typeof result.body.action.error, 'string');
    assert.ok(result.body.action.error.length > 0);
    messages.push([action, result.body.action.error]);
  }
  assert.deepEqual(Object.keys(manager), ['listBundles']);
  assert.equal(mutations.length, 0);

  services.pluginManager = {};
  const unloaded = await call('/api/dsh-updater/check', {});
  assert.equal(unloaded.status, 200);
  const failure = unloaded.body.report.errors.find((entry) => entry.stage === 'compatibility' && entry.target === 'pluginManager.listBundles');
  assert.ok(failure, 'missing listBundles is reported clearly');
  assert.equal(failure.severity, 'error');
  assert.ok(failure.message.includes('0.4.0-rc.1'));
  assert.equal(unloaded.body.report.plugins.length, 0);
  console.log(`PASS compatibility/${mode}:`, JSON.stringify(messages));
} finally {
  try { ctx.effect(() => {}); } catch {}
  rmSync(profile, { recursive: true, force: true });
}
