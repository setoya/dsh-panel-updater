#!/usr/bin/env node
/**
 * Focused integrity checks for malformed hosts, out-of-order reads and the
 * portable sync-code boundary.
 *
 * The shipped bundle keeps all state in a closure, so this test evaluates a
 * copy of client.js with a small test-only capture injected at the end of the
 * module apply(). The generated file on disk is never modified.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.resolve(here, '..', 'client.js');
const source = fs.readFileSync(clientPath, 'utf8');
const marker = '        let slots = ctx && ctx.slots;';
assert.ok(source.includes(marker), 'bundle layout changed: capture anchor is missing');

const capture = [
  '        if (ctx && typeof ctx.capture === "function") ctx.capture({',
  '          store, readStatus, runCheck, runSourceRetry, runAction,',
  '          buildSyncDocument, sanitizeSyncDocument, portableInstallSpecFor,',
  '        });',
].join('\n');
const instrumented = source.replace(marker, `${capture}\n${marker}`);

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function oldReport(name = 'stale-plugin') {
  return {
    plugins: [{ name, version: '1.0.0', from: '1.0.0', status: 'current' }],
    sources: [],
    errors: [],
    finishedAt: Date.now(),
    settings: { autoCheck: true, autoUpdate: true, checkOnStartup: true, intervalMinutes: 120 },
  };
}

function validReport(plugins = []) {
  return {
    plugins,
    sources: [],
    errors: [],
    settings: { autoCheck: true, autoUpdate: true, checkOnStartup: true, intervalMinutes: 120 },
  };
}

function loadClient(fetchImpl) {
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
  };
  let definition = null;
  const windowObject = {
    __ModuleLoader__: {
      load(value) {
        definition = value;
      },
    },
  };
  const documentObject = {
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return { style: {}, dataset: {}, click() {} }; },
    body: { appendChild() {} },
    documentElement: { dataset: {} },
  };
  const navigatorObject = {
    userAgent: 'dsh-client-integrity/1.0',
    clipboard: { writeText: async () => {} },
  };
  const load = new Function(
    'window', 'document', 'navigator', 'fetch',
    'setInterval', 'clearInterval', 'requestAnimationFrame',
    'getComputedStyle', 'console', 'setTimeout', 'clearTimeout',
    instrumented,
  );
  let hooks = null;
  load(
    windowObject,
    documentObject,
    navigatorObject,
    fetchImpl,
    () => 0,
    () => {},
    () => 0,
    () => ({ color: 'rgb(255, 255, 255)' }),
    console,
    setTimeout,
    clearTimeout,
  );
  assert.ok(definition, 'client module was not registered');
  const plugin = definition.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  plugin.apply({
    get() { return undefined; },
    capture(value) { hooks = value; },
  });
  assert.ok(hooks, 'client internals were not captured');
  return { plugin, hooks };
}

const calls = [];
async function test(name, fn) {
  calls.length = 0;
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    console.error(error && error.stack ? error.stack : String(error));
    process.exitCode = 1;
  }
}

await test('malformed GET report clears stale rows and surfaces an error', async () => {
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return response(200, { ok: true, report: { plugins: 'not-an-array' } });
  };
  const { hooks } = loadClient(fetchImpl);
  hooks.store.report = oldReport();
  const result = await hooks.readStatus();
  assert.equal(result, null);
  assert.equal(hooks.store.report, null, 'stale report must not survive an invalid response');
  assert.equal(hooks.store.errorSource, 'status');
  assert.match(hooks.store.error, /没有返回有效.*报告/);
  assert.ok(!calls.some((url) => url.includes('/check')), 'a failed GET must not trigger POST check');
});

await test('GET transport failure keeps the last good report and open-check disables auto POST', async () => {
  const fetchImpl = async () => {
    calls.push('GET');
    throw new TypeError('socket closed');
  };
  const { plugin, hooks } = loadClient(fetchImpl);
  const previous = oldReport('kept-plugin');
  hooks.store.report = previous;
  const result = await hooks.readStatus();
  assert.equal(result, null);
  assert.equal(hooks.store.report, previous, 'a transport failure must not erase a known-good list');
  assert.equal(hooks.store.errorSource, 'status');
  assert.equal(plugin.shouldCheckOnOpen(null), false, 'missing status must not look like an overdue check');
  assert.equal(plugin.shouldCheckOnOpen(previous), false, 'a fresh non-overdue report must not trigger a check');
});

await test('malformed CHECK response is a failure and clears stale rows', async () => {
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return response(200, { ok: true });
  };
  const { hooks } = loadClient(fetchImpl);
  hooks.store.report = oldReport();
  const result = await hooks.runCheck();
  assert.equal(result, null);
  assert.equal(hooks.store.report, null);
  assert.equal(hooks.store.errorSource, 'action');
  assert.match(hooks.store.error, /没有返回有效.*报告/);
  assert.equal(hooks.store.loading, false);
});

await test('malformed retry-sources response is not reported as accepted', async () => {
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return response(202, { ok: true });
  };
  const { hooks } = loadClient(fetchImpl);
  hooks.store.report = oldReport();
  const result = await hooks.runSourceRetry();
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /没有返回有效.*报告/);
  assert.equal(hooks.store.report, null);
  assert.equal(hooks.store.retryingSources, false);
  assert.equal(hooks.store.errorSource, 'action');
});

await test('missing action result is a failure even when report is valid', async () => {
  const fetchImpl = async () => response(200, { ok: true, report: validReport() });
  const { hooks } = loadClient(fetchImpl);
  const result = await hooks.runAction('demo', 'upgrade', {});
  assert.equal(result.ok, false);
  assert.match(result.error, /没有返回可核实|未确认成功/);
});

await test('newer concurrent GET response wins over an older delayed response', async () => {
  let value = 0;
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const current = ++value;
    if (current === 1) {
      await new Promise((resolve) => setTimeout(resolve, 35));
      return response(200, { ok: true, report: validReport([{ name: 'older' }]) });
    }
    return response(200, { ok: true, report: validReport([{ name: 'newer' }]) });
  };
  const { hooks } = loadClient(fetchImpl);
  const first = hooks.readStatus();
  const second = hooks.readStatus();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult, null, 'superseded GET must not be committed');
  assert.equal(secondResult?.plugins?.[0]?.name, 'newer');
  assert.equal(hooks.store.report.plugins[0].name, 'newer');
});

await test('sync export never carries local paths, credentials, ignored state or arbitrary prefs', async () => {
  const { hooks } = loadClient(async () => response(200, { ok: true }));
  hooks.store.settings = {
    autoCheck: false,
    autoUpdate: true,
    checkOnStartup: true,
    intervalMinutes: 45,
    ignoredChecks: ['secret-ignore-entry'],
    autoInstall: true,
    token: 'top-secret-token',
  };
  hooks.store.report = {
    settings: hooks.store.settings,
    plugins: [
      {
        name: 'alpha',
        from: '1.0.0',
        spec: 'alpha@1.2.3',
        remote: { spec: 'alpha@1.2.3', kind: 'registry' },
        platform: { profiles: ['web'], client: 'browser' },
      },
      {
        name: 'local-device-only',
        from: '1.0.0',
        spec: 'file:///C:/Users/private/local-device-only',
        remote: null,
      },
      {
        name: 'credential-repo',
        from: '1.0.0',
        spec: 'git+https://user:password@example.com/repo.git',
        remote: { spec: 'git+https://user:password@example.com/repo.git', kind: 'git' },
      },
      {
        name: 'remote-only',
        from: '1.0.0',
        spec: '',
        remote: { spec: 'remote-only@2.0.0', kind: 'registry' },
      },
      { name: 'dsh-panel-updater', from: '1.0.0', spec: 'dsh-panel-updater@1.0.0' },
    ],
  };
  const document = hooks.buildSyncDocument();
  const serialized = JSON.stringify(document);
  assert.ok(!serialized.includes('password'), 'sync document leaked credential data');
  assert.ok(!serialized.includes('top-secret-token'), 'sync document leaked arbitrary settings');
  assert.ok(!serialized.includes('C:/Users'), 'sync document leaked a local path');
  assert.ok(!serialized.includes('ignoredChecks'), 'ignored state must not leave the device');
  assert.ok(!serialized.includes('token'), 'arbitrary credentials/prefs must not leave the device');
  assert.ok(!serialized.includes('dsh-panel-updater'), 'updater itself is not exported');
  const alpha = document.plugins.find((row) => row.name === 'alpha');
  assert.equal(alpha.spec, 'alpha@1.2.3');
  assert.equal(alpha.remote.spec, 'alpha@1.2.3');
  const local = document.plugins.find((row) => row.name === 'local-device-only');
  assert.equal(local.spec, '');
  assert.equal(local.remote, null);
  const credentialed = document.plugins.find((row) => row.name === 'credential-repo');
  assert.equal(credentialed.spec, '');
  assert.equal(credentialed.remote, null);
  const remoteOnly = document.plugins.find((row) => row.name === 'remote-only');
  assert.equal(remoteOnly.spec, 'remote-only@2.0.0');
  assert.deepEqual(Object.keys(document.settings).sort(), ['autoCheck', 'autoUpdate', 'checkOnStartup', 'intervalMinutes']);
});

await test('a sync code plugin without an install spec is non-portable, not a registry name', async () => {
  const { hooks } = loadClient(async () => response(200, { ok: true }));
  const parsed = hooks.sanitizeSyncDocument({
    format: 'dsh-updater/sync',
    version: 2,
    plugins: [{ name: 'missing-spec', version: '1.0.0' }],
  });
  assert.ok(parsed.document, 'document should still be readable');
  assert.equal(parsed.document.plugins[0].spec, '');
  assert.equal(hooks.portableInstallSpecFor('missing-spec', null, parsed.document.plugins[0].spec), null);
});

console.log(process.exitCode ? '\nclient result integrity checks failed' : '\nAll client result integrity checks passed');
