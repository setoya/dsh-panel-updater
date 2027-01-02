import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const temp = mkdtempSync(join(tmpdir(), 'dsh-updater-transfer-'));
process.env.DSH_HOME = temp;
process.env.DSH_PROFILE_DIR = join(temp, 'profile');
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true });

const { report } = await import('../lib/report.js');
const { applyAccount, previewAccount, saveAccountSnapshot } = await import('../lib/account.js');
const { runImport } = await import('../lib/transfer.js');
const { SELF_NAME } = await import('../lib/constants.js');
const { accountSnapshotFile } = await import('../lib/paths.js');

const accountService = {
  async getState() { return { status: 'credential-stored' }; },
  async getDeviceIdentity() { return { userId: 'user-fixture', deviceId: 'device-fixture' }; },
};

let calls = [];
let bundles = [];
let installResult = { application: 'restart-required', error: null };
const manager = {
  async listBundles() { return bundles.map((item) => ({ ...item })); },
  async installBundle(spec) {
    calls.push(spec);
    if (typeof installResult === 'function') return installResult(spec);
    return installResult;
  },
};
const ctx = {
  get(name) {
    if (name === 'deepseekAccount') return accountService;
    if (name === 'pluginManager') return manager;
    return undefined;
  },
};
let reschedules = 0;
const activation = {
  inFlight: false,
  actionInFlight: false,
  sourceReadInProgress: false,
  drainPendingWork() {},
  reschedule() { reschedules += 1; },
};
const env = { ctx, activation };

try {
  // Imported sync documents never update/replace the running updater itself,
  // deduplicate entries, and accept restart-required as a successful install.
  report.plugins = [];
  report.sync = null;
  report.accountSync = null;
  report.upgradeAll = null;
  installResult = (spec) => {
    if (String(spec).includes('unknown-result')) return {};
    return { application: 'restart-required', error: null };
  };
  await runImport(env, {
    format: 'dsh-updater/sync',
    version: 2,
    plugins: [
      { name: SELF_NAME, version: '9.9.9', spec: `${SELF_NAME}@9.9.9` },
      { name: 'good', version: '1.0.0', spec: 'good@1.0.0' },
      { name: 'good', version: '1.0.0', spec: 'good@1.0.0' },
      { name: 'unknown-result', version: '1.0.0', spec: 'unknown-result@1.0.0' },
      { name: 'local-only', version: '1.0.0', spec: 'local-only@file:C:/local/tarball.tgz' },
    ],
  });
  assert.equal(report.sync.running, false);
  assert.equal(report.sync.error, null);
  assert.deepEqual(calls, ['good@1.0.0', 'unknown-result@1.0.0']);
  const good = report.sync.items.find((item) => item.name === 'good');
  assert.equal(good.status, 'installed');
  assert.equal(good.reason, 'restart-required');
  const unknown = report.sync.items.find((item) => item.name === 'unknown-result');
  assert.equal(unknown.status, 'failed');
  assert.match(unknown.reason, /宿主没有返回可确认的结果/);
  assert.equal(report.sync.items.some((item) => item.name === SELF_NAME), false);
  assert.equal(report.sync.items.filter((item) => item.name === 'good').length, 1);
  assert.equal(report.sync.items.find((item) => item.name === 'local-only').status, 'manual');

  // Account snapshots omit the updater and previews deduplicate untrusted data.
  report.plugins = [
    { name: SELF_NAME, version: '1.2.5', spec: `${SELF_NAME}@1.2.5` },
    { name: 'good', version: '1.0.0', spec: 'good@1.0.0' },
  ];
  const saved = await saveAccountSnapshot(ctx);
  assert.equal(saved.ok, true);
  assert.equal(saved.count, 1);
  const snapshotFile = accountSnapshotFile('user-fixture');
  const document = JSON.parse(readFileSync(snapshotFile, 'utf8'));
  assert.equal(document.plugins.some((item) => item.name === SELF_NAME), false);
  document.plugins.push(
    { name: SELF_NAME, version: '9.9.9', spec: `${SELF_NAME}@9.9.9` },
    { name: 'good', version: '1.1.0', spec: 'good@1.1.0' },
    { name: '', version: '1.0.0', spec: 'empty@1.0.0' },
  );
  mkdirSync(dirname(snapshotFile), { recursive: true });
  writeFileSync(snapshotFile, JSON.stringify(document), 'utf8');
  const preview = await previewAccount(ctx, 'desktop');
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.items.map((item) => item.name), ['good']);

  bundles = [];
  calls = [];
  installResult = { application: 'restart-required', error: null };
  await applyAccount(env, ['good', 'good', 'ghost', SELF_NAME], 'desktop');
  assert.deepEqual(calls, ['good@1.0.0']);
  const installed = report.accountSync.items.find((item) => item.name === 'good');
  assert.equal(installed.status, 'installed');
  assert.equal(installed.reason, 'restart-required');
  const ghost = report.accountSync.items.find((item) => item.name === 'ghost');
  assert.equal(ghost.status, 'failed');
  assert.equal(report.accountSync.items.some((item) => item.name === SELF_NAME), true);
  assert.equal(report.accountSync.items.some((item) => item.name === SELF_NAME && item.status === 'installed'), false);

  // An existing bundle is present and never reinstalled. An unknown Host result
  // is a failure rather than a silent success.
  bundles = [{ name: 'good', version: '1.0.0' }];
  calls = [];
  await applyAccount(env, ['good'], 'desktop');
  assert.deepEqual(calls, []);
  assert.equal(report.accountSync.items.find((item) => item.name === 'good').status, 'present');
  bundles = [];
  installResult = {};
  await applyAccount(env, ['good'], 'desktop');
  assert.equal(report.accountSync.items.find((item) => item.name === 'good').status, 'failed');

  console.log('PASS account-transfer: 27 checks');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
