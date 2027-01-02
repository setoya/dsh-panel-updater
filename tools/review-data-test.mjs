// Regression coverage for the data/recovery/upgrade review fixes:
// failed-update recovery, unreadable declarations, account snapshot
// completeness, import validation/atomicity, registry lookup failures and
// semver peer range checks. Runs entirely in temporary DSH_HOME/DSH_PROFILE_DIR.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-updater-data-review-'));
let profileSeq = 0;

function newProfile(label) {
  const base = join(tempRoot, `${String(++profileSeq).padStart(2, '0')}-${label}`);
  const home = join(base, 'home');
  const profile = join(base, 'profile');
  mkdirSync(join(home, 'updater-sync'), { recursive: true });
  mkdirSync(profile, { recursive: true });
  process.env.DSH_HOME = home;
  process.env.DSH_PROFILE_DIR = profile;
  return { base, home, profile };
}

newProfile('bootstrap');
globalThis.fetch = async () => { throw new Error('offline'); };

const { report, resetReport } = await import('../lib/report.js');
const { runAction } = await import('../lib/run-action.js');
const { readSettings, writeSettings } = await import('../lib/settings.js');
const { profileRoot } = await import('../lib/paths.js');
const { runImport } = await import('../lib/transfer.js');
const { saveAccountSnapshot } = await import('../lib/account.js');
const { accountSnapshotFile } = await import('../lib/paths.js');
const {
  createCheckpoint,
  verifyCheckpoint,
  listCheckpoints,
  declarationsSatisfiedByCheckpoint,
} = await import('../lib/checkpoints.js');
const { packagesInUse } = await import('../lib/locks.js');
const { checkDependencies, satisfiesRange } = await import('../lib/health.js');

let checks = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  checks += 1;
}
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  checks += 1;
}

const name = 'data-review-alpha';
const from = '1.0.0';
const to = '2.0.0';
const applied = { application: 'applied' };
const restart = { application: 'restart-required' };
const bundle = { name, version: from, update: 'registry', source: '', rows: [{ entryId: 'unit' }] };
const row = () => ({ name, from, to, status: 'available', deps: { installable: [], missing: [] } });
const listed = (...versions) => ({ status: 'listed', versions: versions.map((version) => ({ version })) });

function packageDir(profile, id) {
  return join(profile, 'node_modules', ...id.split('/'));
}
function installPackage(profile, id, version) {
  const dir = packageDir(profile, id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name: id, version, main: 'dist/index.js' }, null, 2)}\n`);
  writeFileSync(join(dir, 'dist', 'index.js'), `export const marker = ${JSON.stringify(version)};\n`);
}
function mockManager(overrides = {}) {
  return {
    listBundles: async () => [bundle],
    listPlugins: async () => [],
    listVersions: async () => listed(to),
    updateBundle: async () => applied,
    installBundle: async () => applied,
    removeBundle: async () => applied,
    setBundleEnabled: async () => applied,
    setPluginEnabled: async () => applied,
    ...overrides,
  };
}
function actionEnv(manager, activation = {}) {
  return {
    ctx: { get: () => manager },
    activation: { drainPendingWork() {}, ...activation },
  };
}
function importEnv(manager, activation = {}) {
  return {
    ctx: { get: (id) => (id === 'pluginManager' ? manager : undefined) },
    activation: {
      inFlight: false,
      actionInFlight: false,
      sourceReadInProgress: false,
      drainPendingWork() {},
      reschedule() {},
      ...activation,
    },
  };
}
function prepareUpgrade(label) {
  const { profile } = newProfile(label);
  resetReport('data-review');
  report.running = false;
  report.sync = null;
  report.accountSync = null;
  report.upgradeAll = null;
  report.plugins = [row()];
  installPackage(profile, name, from);
  return profile;
}

try {
  // 1. Failed update with a failed recovery reports ok:false and never throws
  //    a ReferenceError; the package lock is released on every path.
  {
    const profile = prepareUpgrade('upgrade-recovery');
    let updateCalled = false;
    let recovery = null;
    const result = await runAction(
      actionEnv(mockManager({
        updateBundle: async () => {
          updateCalled = true;
          installPackage(profile, name, '1.5.0');
          throw new Error('fixture update failed');
        },
      })),
      name,
      'upgrade',
    );
    ok(updateCalled, 'upgrade should call updateBundle');
    equal(result?.ok, false, 'failed update must not report ok');
    ok(typeof result?.error === 'string' && result.error.length > 0, 'failed update must report an error');
    ok(!/ReferenceError|\brecovery is not defined\b/.test(String(result?.error)), 'no recovery ReferenceError');
    equal(packagesInUse(), false, 'package lock must be released after failed update');
    recovery = result?.error ?? '';
    ok(/恢复|失败|fixture update failed/.test(recovery), 'error should explain the failure/recovery');
  }
  {
    // 5a. Registry lookup refused (network): never masquerade as current, never update.
    prepareUpgrade('registry-refused');
    let updateCalls = 0;
    const result = await runAction(
      actionEnv(mockManager({
        listVersions: async () => ({ status: 'refused', problem: 'network' }),
        updateBundle: async () => { updateCalls += 1; return applied; },
      })),
      name,
      'upgrade',
    );
    equal(updateCalls, 0, 'registry refusal must not call updateBundle');
    equal(result?.ok, false, 'registry refusal must be an explicit failure');
    ok(!['current', 'already-current'].includes(result?.status), 'registry refusal must not report current');
    ok(typeof result?.error === 'string' && result.error.length > 0, 'registry refusal must include an error');
    equal(packagesInUse(), false, 'package lock must be released after registry refusal');
  }
  {
    // 5b. A thrown listVersions is also an explicit failure, not a current claim.
    prepareUpgrade('registry-throws');
    let updateCalls = 0;
    const result = await runAction(
      actionEnv(mockManager({
        listVersions: async () => { throw new Error('fixture network down'); },
        updateBundle: async () => { updateCalls += 1; return applied; },
      })),
      name,
      'upgrade',
    );
    equal(updateCalls, 0, 'thrown lookup must not call updateBundle');
    equal(result?.ok, false, 'thrown lookup must be an explicit failure');
    ok(!['current', 'already-current'].includes(result?.status), 'thrown lookup must not report current');
    ok(/查询失败|fixture network down/.test(String(result?.error ?? '')), 'lookup error should be explained');
    equal(packagesInUse(), false, 'package lock must be released after thrown lookup');
  }
  {
    // 5c. A listed answer that pickRegistryVersion rejects (malformed list)
    //     must also surface as registry-unavailable, never as current.
    prepareUpgrade('registry-malformed');
    let updateCalls = 0;
    const result = await runAction(
      actionEnv(mockManager({
        listVersions: async () => ({ status: 'listed' }),
        updateBundle: async () => { updateCalls += 1; return applied; },
      })),
      name,
      'upgrade',
    );
    equal(updateCalls, 0, 'malformed listed answer must not call updateBundle');
    equal(result?.ok, false, 'malformed listed answer must be an explicit failure');
    equal(result?.status, 'registry-unavailable', 'pickRegistryVersion failure must be registry-unavailable');
    ok(typeof result?.error === 'string' && result.error.length > 0, 'malformed listed answer must include an error');
    equal(packagesInUse(), false, 'package lock must be released after malformed registry answer');
  }

  // 2. Unreadable declarations abort checkpoint creation; missing backups and
  //    unaccounted declaration records never verify; intentional absence stays valid.
  {
    const { profile } = newProfile('checkpoint-unreadable');
    installPackage(profile, name, from);
    writeFileSync(join(profile, 'package.json'), `${JSON.stringify({ name: 'fixture-profile', private: true, dependencies: { [name]: from } }, null, 2)}\n`);
    writeFileSync(join(profile, 'cordis.patch.yml'), `- id: data-review\n  name: '${name}'\n  disabled: false\n`);
    const lock = join(profile, 'pnpm-lock.yaml');
    writeFileSync(lock, "lockfileVersion: '9.0'\n");
    const original = fs.promises.readFile;
    let hits = 0;
    fs.promises.readFile = async (file, ...args) => {
      if (file === lock) {
        hits += 1;
        throw Object.assign(new Error('fixture read failure'), { code: 'EACCES' });
      }
      return original(file, ...args);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        () => createCheckpoint({ profileDir: profile, name, expectedFrom: from, to, kind: 'registry', sourceSpec: name }),
        /无法读取配置声明 pnpm-lock\.yaml/,
      );
    } finally {
      fs.promises.readFile = original;
      syncBuiltinESMExports();
    }
    ok(hits > 0, 'fault injection should hit pnpm-lock.yaml');
    equal((await listCheckpoints(profile)).length, 0, 'unreadable declaration must not produce a checkpoint');

    const checkpoint = await createCheckpoint({ profileDir: profile, name, expectedFrom: from, to, kind: 'registry', sourceSpec: name });
    ok(Object.hasOwn(checkpoint.configHashes, 'pnpm-lock.yaml'), 'valid checkpoint records pnpm-lock.yaml');
    equal((await verifyCheckpoint(profile, checkpoint.id)).id, checkpoint.id, 'valid checkpoint verifies');

    const metaFile = join(profile, 'dsh-updater-checkpoints', checkpoint.id, 'checkpoint.json');
    const savedMeta = readFileSync(metaFile, 'utf8');
    const dropped = JSON.parse(savedMeta);
    delete dropped.configHashes['pnpm-lock.yaml'];
    writeFileSync(metaFile, JSON.stringify(dropped, null, 2));
    await assert.rejects(() => verifyCheckpoint(profile, checkpoint.id), /没有记录在元数据中|缺少配置声明/);
    checks += 1;
    writeFileSync(metaFile, savedMeta);
    equal((await verifyCheckpoint(profile, checkpoint.id)).id, checkpoint.id, 'restored metadata verifies again');

    rmSync(join(profile, 'dsh-updater-checkpoints', checkpoint.id, 'config', 'pnpm-lock.yaml'));
    await assert.rejects(() => verifyCheckpoint(profile, checkpoint.id), /缺少配置声明 pnpm-lock\.yaml/);
    checks += 1;
  }
  {
    const { profile } = newProfile('checkpoint-absent');
    installPackage(profile, name, from);
    writeFileSync(join(profile, 'package.json'), `${JSON.stringify({ name: 'fixture-profile', private: true, dependencies: { [name]: from } }, null, 2)}\n`);
    writeFileSync(join(profile, 'cordis.patch.yml'), `- id: data-review\n  name: '${name}'\n  disabled: false\n`);
    const checkpoint = await createCheckpoint({ profileDir: profile, name, expectedFrom: from, to, kind: 'registry', sourceSpec: name });
    assert.deepEqual(Object.keys(checkpoint.configHashes).sort(), ['cordis.patch.yml', 'package.json']);
    checks += 1;
    for (const absent of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.yml']) {
      ok(Array.isArray(checkpoint.absentDeclarations) && checkpoint.absentDeclarations.includes(absent), `intentional absence recorded: ${absent}`);
    }
    equal((await verifyCheckpoint(profile, checkpoint.id)).id, checkpoint.id, 'intentional absence verifies');
    equal(await declarationsSatisfiedByCheckpoint(profile, checkpoint.id), true, 'intentional absence still satisfies declarations');

    const metaFile = join(profile, 'dsh-updater-checkpoints', checkpoint.id, 'checkpoint.json');
    const savedMeta = readFileSync(metaFile, 'utf8');
    const stripped = JSON.parse(savedMeta);
    stripped.absentDeclarations = [];
    writeFileSync(metaFile, JSON.stringify(stripped, null, 2));
    await assert.rejects(() => verifyCheckpoint(profile, checkpoint.id), /缺少配置声明记录/);
    checks += 1;
    writeFileSync(metaFile, savedMeta);
    equal((await verifyCheckpoint(profile, checkpoint.id)).id, checkpoint.id, 'restored absence metadata verifies');
  }

  // 3. Account snapshots refuse an in-progress or unfinished empty scan and
  //    preserve the last valid snapshot; a finished empty scan is allowed.
  {
    newProfile('snapshot');
    const accountCtx = { get: () => null };
    resetReport('snapshot');
    report.running = false;
    report.plugins = [{ name: 'alpha', from: '1.0.0', spec: 'alpha@1.0.0', remote: null, category: 'tools', enabled: true }];
    report.errors = [];
    const first = await saveAccountSnapshot(accountCtx);
    equal(first.ok, true, 'completed snapshot should save');
    equal(first.count, 1, 'completed snapshot should contain one plugin');
    const file = accountSnapshotFile(first.key);
    const before = readFileSync(file, 'utf8');
    equal(JSON.parse(before).plugins.length, 1, 'snapshot file should contain the plugin');

    resetReport('interrupted');
    const during = await saveAccountSnapshot(accountCtx);
    equal(during.ok, false, 'snapshot during running scan must be rejected');
    ok(/检查|报告|未完成/.test(String(during.error ?? '')), 'mid-scan rejection should explain the scan state');
    equal(readFileSync(file, 'utf8'), before, 'mid-scan attempt must not overwrite the previous snapshot');

    resetReport('empty-scan');
    report.running = false;
    report.finishedAt = Date.now();
    report.plugins = [];
    report.errors = [];
    const empty = await saveAccountSnapshot(accountCtx);
    equal(empty.ok, true, 'finished scan with an explicit empty list should be saveable');
    equal(empty.count, 0, 'finished empty snapshot count should be zero');
    equal(JSON.parse(readFileSync(file, 'utf8')).plugins.length, 0, 'finished empty snapshot should be written');

    resetReport('unfinished-empty');
    report.running = false;
    const beforeUnfinished = readFileSync(file, 'utf8');
    const unfinished = await saveAccountSnapshot(accountCtx);
    equal(unfinished.ok, false, 'unfinished empty scan must not be saved as empty list');
    equal(readFileSync(file, 'utf8'), beforeUnfinished, 'unfinished empty scan must preserve the previous snapshot');
  }

  // 4. Import validates versions/fields and reads host state before committing
  //    settings; invalid documents and lookup failures leave settings untouched.
  {
    newProfile('import');
    report.sync = null;
    writeSettings({ autoUpdate: false });
    const plug = { name: 'beta', version: '1.0.0', spec: 'beta@1.0.0' };
    let listCalls = 0;
    let installCalls = 0;
    await runImport(importEnv(mockManager({
      listBundles: async () => { listCalls += 1; return []; },
      installBundle: async () => { installCalls += 1; return restart; },
    })), {
      format: 'dsh-updater/sync',
      version: 999,
      settings: { autoUpdate: true },
      plugins: [plug],
    });
    ok(Boolean(report.sync?.error), 'unknown document version must report an error');
    ok(/版本/.test(report.sync.error), 'unknown document version error should mention the version');
    equal(listCalls, 0, 'unknown document version must be rejected before listing bundles');
    equal(installCalls, 0, 'unknown document version must not install anything');
    equal(readSettings().autoUpdate, false, 'unknown document version must not change settings');

    await runImport(importEnv(mockManager({
      listBundles: async () => { listCalls += 1; throw new Error('fixture list failed'); },
      installBundle: async () => { installCalls += 1; return restart; },
    })), {
      format: 'dsh-updater/sync',
      version: 2,
      settings: { autoUpdate: true },
      plugins: [plug],
    });
    ok(Boolean(report.sync?.error), 'listBundles failure must report an error');
    ok(/fixture list failed/.test(report.sync.error), 'listBundles failure should be explained');
    equal(installCalls, 0, 'listBundles failure must not install anything');
    equal(readSettings().autoUpdate, false, 'listBundles failure must not partially write settings');

    await runImport(importEnv({
      listBundles: async () => [],
    }), {
      format: 'dsh-updater/sync',
      version: 2,
      settings: { autoUpdate: true },
      plugins: [plug],
    });
    ok(Boolean(report.sync?.error), 'missing installBundle capability must be reported');
    equal(readSettings().autoUpdate, false, 'missing installBundle capability must not write settings');

    await runImport(importEnv({
      listBundles: async () => [],
      installBundle: async (spec) => { installCalls += 1; return spec === 'beta@1.0.0' ? restart : applied; },
    }), {
      format: 'dsh-updater/sync',
      version: 1,
      settings: { autoUpdate: true },
      plugins: [plug, plug],
    });
    equal(report.sync?.error, null, 'valid import should succeed after earlier failures');
    equal(installCalls, 1, 'duplicate import entries should install once');
    equal(report.sync.items.length, 1, 'duplicate import entries should produce one item');
    equal(report.sync.items[0].status, 'installed', 'valid import item should be installed');
    equal(report.sync.items[0].reason, 'restart-required', 'restart-required should be preserved');
    equal(readSettings().autoUpdate, true, 'valid import should commit settings');
  }

  // 6. Peer dependency ranges are checked with semver, not mere existence.
  {
    const { profile } = newProfile('health');
    installPackage(profile, 'fixture-peer', '1.0.0');
    const incompatible = checkDependencies(name, { peerDependencies: { 'fixture-peer': '^2.0.0' } });
    equal(incompatible.missing.length, 0, 'installed but incompatible peer is not missing');
    equal(incompatible.incompatible.length, 1, 'installed incompatible peer should be reported');
    equal(incompatible.incompatible[0].name, 'fixture-peer', 'incompatible entry should name the peer');
    equal(incompatible.incompatible[0].range, '^2.0.0', 'incompatible entry should keep the range');
    equal(incompatible.incompatible[0].installed, '1.0.0', 'incompatible entry should keep the installed version');
    equal(incompatible.mismatched.length, 1, 'mismatched alias should expose the same finding');
    equal(incompatible.complete, false, 'incompatible required peer must not be complete');

    const compatible = checkDependencies(name, { peerDependencies: { 'fixture-peer': '^1.0.0' } });
    equal(compatible.incompatible.length, 0, 'compatible peer should not be reported');
    equal(compatible.complete, true, 'compatible peer set should be complete');
    const union = checkDependencies(name, { peerDependencies: { 'fixture-peer': '^1.0.0 || ^2.0.0' } });
    equal(union.incompatible.length, 0, 'matching union range should be compatible');
    const tilde = checkDependencies(name, { peerDependencies: { 'fixture-peer': '~1.0.0' } });
    equal(tilde.complete, true, 'tilde range should be understood');
    const strictGreater = checkDependencies(name, { peerDependencies: { 'fixture-peer': '>1.0.0' } });
    equal(strictGreater.complete, false, 'strict greater-than should reject the exact version');
    const optional = checkDependencies(name, {
      peerDependencies: { 'fixture-missing-optional': '^1.0.0' },
      peerDependenciesMeta: { 'fixture-missing-optional': { optional: true } },
    });
    equal(optional.missing.length, 0, 'optional missing peer must not be reported missing');
    equal(optional.optionalMissing.includes('fixture-missing-optional'), true, 'optional missing peer should be listed separately');
    equal(optional.complete, true, 'optional missing peer must not make required deps incomplete');
    const provided = checkDependencies(name, { peerDependencies: { react: '^99.0.0' } });
    equal(provided.incompatible.length, 0, 'host-provided peers stay excluded');
    equal(provided.missing.length, 0, 'host-provided peers stay excluded from missing');

    equal(satisfiesRange('1.2.3', '>=1.2.3 <2.0.0'), true, 'comparator intersection should match');
    equal(satisfiesRange('1.2.4', '>=1.2.3 <2.0.0'), true, 'comparator intersection should match newer patch');
    equal(satisfiesRange('2.0.0', '>=1.2.3 <2.0.0'), false, 'exclusive upper bound should reject');
    equal(satisfiesRange('0.2.9', '^0.2.3'), true, 'caret 0.2 range should stay within minor');
    equal(satisfiesRange('0.3.0', '^0.2.3'), false, 'caret 0.2 range should reject next minor');
    equal(satisfiesRange('0.0.4', '^0.0.3'), false, 'caret 0.0.3 should reject next patch');
    equal(satisfiesRange('1.2.3-beta.1', '^1.2.3-beta.0'), true, 'prerelease opt-in with same tuple should match');
    equal(satisfiesRange('1.5.0-beta.1', '^1.0.0'), false, 'prerelease without opt-in should not match');
    equal(satisfiesRange('not-a-version', '^1.0.0'), false, 'unparsable installed version must not be compatible');
    equal(satisfiesRange('1.0.0', 'latest'), false, 'non-semver range must not be treated as compatible');
  }

  equal(profileRoot(), process.env.DSH_PROFILE_DIR, 'active profile should remain isolated');
  console.log(`PASS review-data: ${checks} checks`);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
