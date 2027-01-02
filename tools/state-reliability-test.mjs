// Regression coverage for state files, settings/history fallback, checkpoint
// metadata recovery and the restore safety-point / transaction boundaries.
// Every scenario runs in a fresh temporary DSH_HOME and DSH_PROFILE_DIR.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-updater-state-'));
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

const { readSettingsDetailed, readSettings, writeSettings } = await import('../lib/settings.js');
const {
  readUpdateHistory,
  updateHistoryStatus,
  writeUpdateHistory,
  recordUpdateHistory,
} = await import('../lib/history.js');
const {
  readSelfUpdateState,
  writeSelfUpdateState,
  selfUpdateStatus,
  clearSelfUpdateState,
  selfUpdateStateFile,
} = await import('../lib/self-update.js');
const { saveAccountSnapshot, previewAccount } = await import('../lib/account.js');
const { report, resetReport } = await import('../lib/report.js');
const { accountSnapshotFile, updateHistoryFile, settingsFile } = await import('../lib/paths.js');
const { writeTextAtomic, readJsonDetailed } = await import('../lib/util.js');
const {
  createCheckpoint,
  getCheckpoint,
  listCheckpoints,
  setCheckpointStatus,
  verifyCheckpoint,
  installedVersionOnDisk,
} = await import('../lib/checkpoints.js');
const { restorePoint, restoreCheckpointFiles, inspectRestoreState, recoverInterruptedRestore } = await import('../lib/restore.js');
const { restorePointAction } = await import('../lib/actions-rollback.js');

function packageDir(profileDir, name) {
  return join(profileDir, 'node_modules', ...name.split('/'));
}

function installPackage(profileDir, name, version, marker = version) {
  const dir = packageDir(profileDir, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name, version, main: 'dist/index.js' }, null, 2)}\n`);
  writeFileSync(join(dir, 'dist', 'index.js'), `export const marker = ${JSON.stringify(marker)};\n`);
  return dir;
}

function writeDeclarations(profileDir, name, version, { deps = {}, disabled = false } = {}) {
  const dependencies = { ...deps, [name]: version };
  writeFileSync(
    join(profileDir, 'package.json'),
    `${JSON.stringify({ name: 'fixture-profile', private: true, dependencies }, null, 2)}\n`,
  );
  writeFileSync(
    join(profileDir, 'cordis.patch.yml'),
    `- id: fixture\n  name: '${name}'\n  disabled: ${disabled ? 'true' : 'false'}\n`,
  );
  writeFileSync(
    join(profileDir, 'pnpm-lock.yaml'),
    `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '${name}':\n        specifier: ${version}\n        version: ${version}\n`,
  );
}

async function seedCheckpoint(profileDir, name, version, to = '2.0.0', marker = version) {
  installPackage(profileDir, name, version, marker);
  writeDeclarations(profileDir, name, version);
  return createCheckpoint({
    profileDir,
    name,
    expectedFrom: version,
    to,
    action: 'update',
    kind: 'registry',
    sourceSpec: `npm:${name}@${version}`,
  });
}

function hasTemporary(directory) {
  return readdirSync(directory).some((entry) => entry.endsWith('.tmp'));
}

function corruptFileFor(file) {
  const dir = dirname(file);
  const prefix = `${file.slice(dir.length + 1)}.corrupt-`;
  return readdirSync(dir).find((entry) => entry.startsWith(prefix));
}

function treeDigest(root) {
  const digest = createHash('sha256');
  let files = 0;
  let bytes = 0;
  const walk = (dir, relative = '') => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      const info = lstatSync(full);
      if (entry.isSymbolicLink()) {
        files += 1;
        digest.update(`l\0${rel}\0${readlinkSync(full)}\0`);
      } else if (entry.isDirectory()) {
        digest.update(`d\0${rel}\0`);
        walk(full, rel);
      } else if (entry.isFile()) {
        const data = readFileSync(full);
        files += 1;
        bytes += data.length;
        digest.update(`f\0${rel}\0${data.length}\0`);
        digest.update(data);
      }
    }
  };
  walk(root);
  return { files, bytes, sha256: digest.digest('hex') };
}

function writeJournal(checkpointDir, id, name, journal) {
  writeFileSync(
    join(checkpointDir, 'restore-journal.json'),
    `${JSON.stringify({ schema: 1, id, name, startedAt: Date.now(), ...journal }, null, 2)}\n`,
  );
}

function checkpointDir(profileDir, id) {
  return join(profileDir, 'dsh-updater-checkpoints', id);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('util: atomic write keeps a validated backup and preserves unreadable primaries', async () => {
  const { profile } = newProfile('util');
  const file = join(profile, 'state.json');
  writeTextAtomic(file, JSON.stringify({ v: 1 }));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { v: 1 });
  assert.equal(hasTemporary(profile), false);

  writeTextAtomic(file, JSON.stringify({ v: 2 }));
  assert.deepEqual(JSON.parse(readFileSync(`${file}.bak`, 'utf8')), { v: 1 });

  // A schema-invalid primary must be quarantined, not promoted to .bak.
  writeFileSync(file, JSON.stringify({ v: 'bad' }));
  writeTextAtomic(file, JSON.stringify({ v: 3 }), { validate: (value) => typeof value?.v === 'number' });
  assert.deepEqual(JSON.parse(readFileSync(`${file}.bak`, 'utf8')), { v: 1 });
  assert.ok(corruptFileFor(file));
  assert.equal(hasTemporary(profile), false);

  writeTextAtomic(file, JSON.stringify({ v: 4 }));
  assert.deepEqual(JSON.parse(readFileSync(`${file}.bak`, 'utf8')), { v: 3 });
  writeFileSync(file, '{broken');
  const repaired = readJsonDetailed(file, {
    validate: (value) => typeof value?.v === 'number',
    repair: true,
  });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.source, 'backup');
  assert.equal(repaired.repaired, true);
  assert.equal(repaired.value.v, 3);
  assert.ok(repaired.corruptPath && existsSync(repaired.corruptPath));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { v: 3 });

  // A directory at the state path is never moved or overwritten.
  const directory = join(profile, 'blocked');
  mkdirSync(directory);
  writeFileSync(join(directory, 'keep.txt'), 'keep');
  assert.throws(() => writeTextAtomic(directory, '{"v":1}'), /已拒绝覆盖/);
  assert.equal(lstatSync(directory).isDirectory(), true);
  assert.equal(readFileSync(join(directory, 'keep.txt'), 'utf8'), 'keep');
});

test('settings: legacy migration and corrupt-primary fallback repair', async () => {
  newProfile('settings-legacy');
  const legacyFile = settingsFile();
  writeFileSync(
    legacyFile,
    `${JSON.stringify({ autoUpdate: false, intervalMinutes: 30, ignored: ['x:y'] }, null, 2)}\n`,
  );
  const legacy = readSettingsDetailed();
  assert.equal(legacy.migrated, true);
  assert.equal(legacy.settings.autoUpdate, false);
  assert.equal(legacy.settings.intervalMinutes, 30);
  writeSettings({ intervalMinutes: 45 });
  const migrated = JSON.parse(readFileSync(legacyFile, 'utf8'));
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.autoUpdate, false);
  assert.equal(migrated.intervalMinutes, 45);
  assert.ok(existsSync(`${legacyFile}.bak`));

  const { profile } = newProfile('settings-repair');
  const file = settingsFile();
  writeSettings({ autoUpdate: false, intervalMinutes: 30 });
  writeSettings({ intervalMinutes: 45 });
  assert.deepEqual(JSON.parse(readFileSync(`${file}.bak`, 'utf8')).intervalMinutes, 30);
  writeFileSync(file, '{ broken');
  const recovered = readSettingsDetailed();
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.repaired, true);
  assert.equal(recovered.source, 'backup');
  assert.equal(recovered.settings.autoUpdate, false);
  assert.equal(recovered.settings.intervalMinutes, 30);
  assert.ok(recovered.corruptPath && existsSync(recovered.corruptPath));
  writeSettings({ intervalMinutes: 60 });
  const afterRepair = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(afterRepair.autoUpdate, false);
  assert.equal(afterRepair.intervalMinutes, 60);
  assert.equal(hasTemporary(profile), false);
});

test('settings: corrupt without backup is conservative and refuse to overwrite without force', async () => {
  const { profile } = newProfile('settings-conservative');
  const file = settingsFile();
  writeFileSync(file, '{ broken');
  const state = readSettingsDetailed();
  assert.equal(state.conservative, true);
  assert.equal(state.recovered, false);
  assert.equal(state.settings.autoCheck, false);
  assert.equal(state.settings.autoUpdate, false);
  assert.equal(state.settings.checkOnStartup, false);
  assert.match(state.warning, /没有可用的备份/);
  assert.equal(readSettings().autoUpdate, false);
  const before = readFileSync(file, 'utf8');
  assert.throws(() => writeSettings({ autoUpdate: true }), /保守模式/);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(existsSync(`${file}.bak`), false);

  writeSettings({ autoUpdate: true }, { force: true });
  const forced = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(forced.schemaVersion, 2);
  assert.equal(forced.autoUpdate, true);
  assert.ok(corruptFileFor(file));
  assert.equal(readFileSync(file, 'utf8').includes('broken'), false);

  newProfile('settings-not-file');
  writeSettings({ autoUpdate: false });
  writeSettings({ intervalMinutes: 35 });
  rmSync(settingsFile());
  mkdirSync(settingsFile());
  writeFileSync(join(settingsFile(), 'marker.txt'), 'keep');
  const blocked = readSettingsDetailed();
  assert.equal(blocked.conservative, true);
  assert.equal(blocked.source, 'not-file');
  assert.equal(blocked.settings.autoUpdate, false);
  assert.equal(blocked.repaired, false);
  assert.throws(() => writeSettings({ autoUpdate: true }), /设置路径当前不可写/);
  assert.equal(lstatSync(settingsFile()).isDirectory(), true);
  assert.equal(readFileSync(join(settingsFile(), 'marker.txt'), 'utf8'), 'keep');
});

test('history: backup fallback repairs, corrupt records keep evidence, directories are never overwritten', async () => {
  const { profile } = newProfile('history-repair');
  const file = updateHistoryFile();
  const entry = (name) => ({
    id: `${name}-1`,
    name,
    from: '1.0.0',
    to: '2.0.0',
    at: Date.now(),
    kind: 'registry',
    rollbackable: true,
  });
  writeUpdateHistory([entry('a')]);
  writeUpdateHistory([entry('b'), entry('a')]);
  writeFileSync(file, 'not json');
  const status = updateHistoryStatus();
  assert.equal(status.recovered, true);
  assert.equal(status.repaired, true);
  assert.equal(status.source, 'backup');
  assert.equal(readUpdateHistory()[0].name, 'a');
  assert.ok(corruptFileFor(file));

  const noBackup = newProfile('history-corrupt').profile;
  assert.ok(recordUpdateHistory({ name: 'c', from: '1.0.0', to: '2.0.0', release: false, application: 'applied' }));
  writeFileSync(updateHistoryFile(), '{broken');
  assert.ok(recordUpdateHistory({ name: 'd', from: '1.0.0', to: '2.0.0', release: false, application: 'applied' }));
  assert.ok(corruptFileFor(updateHistoryFile()));
  assert.equal(readUpdateHistory()[0].name, 'd');
  assert.equal(hasTemporary(noBackup), false);

  newProfile('history-directory');
  writeUpdateHistory([entry('a')]);
  writeUpdateHistory([entry('b')]);
  rmSync(updateHistoryFile());
  mkdirSync(updateHistoryFile());
  writeFileSync(join(updateHistoryFile(), 'keep.txt'), 'keep');
  assert.equal(
    recordUpdateHistory({ name: 'c', from: '1.0.0', to: '2.0.0', release: false, application: 'applied' }),
    null,
  );
  assert.equal(lstatSync(updateHistoryFile()).isDirectory(), true);
  assert.equal(readFileSync(join(updateHistoryFile(), 'keep.txt'), 'utf8'), 'keep');
  const directoryStatus = updateHistoryStatus();
  assert.equal(directoryStatus.source, 'backup');
  assert.equal(directoryStatus.repaired, false);
});

test('self-update state: backup repair and schema-invalid primary does not clobber .bak', async () => {
  newProfile('self-repair');
  writeSelfUpdateState({ phase: 'pending', from: '1.0.0', to: '1.1.0', at: 10 });
  writeSelfUpdateState({ phase: 'succeeded', from: '1.0.0', to: '1.1.0', at: 20, consumed: true });
  writeFileSync(selfUpdateStateFile(), JSON.stringify({ phase: 'bogus', from: '', to: '' }));
  const status = selfUpdateStatus();
  assert.equal(status.recovered, true);
  assert.equal(status.repaired, true);
  assert.equal(status.source, 'backup');
  assert.ok(status.corruptPath && existsSync(status.corruptPath));
  const recovered = readSelfUpdateState();
  assert.equal(recovered.phase, 'pending');
  assert.equal(recovered.to, '1.1.0');

  const { profile } = newProfile('self-write');
  writeSelfUpdateState({ phase: 'pending', from: '1.0.0', to: '1.1.0', at: 10 });
  writeSelfUpdateState({ phase: 'succeeded', from: '1.0.0', to: '1.1.0', at: 20, consumed: true });
  writeFileSync(selfUpdateStateFile(), JSON.stringify({ phase: 'bogus', from: '', to: '' }));
  writeSelfUpdateState({ phase: 'succeeded', from: '1.0.0', to: '1.2.0', at: 30, consumed: true });
  const backup = JSON.parse(readFileSync(`${selfUpdateStateFile()}.bak`, 'utf8'));
  assert.equal(backup.phase, 'pending');
  assert.equal(backup.to, '1.1.0');
  assert.equal(readSelfUpdateState().to, '1.2.0');
  assert.ok(corruptFileFor(selfUpdateStateFile()));
  assert.equal(hasTemporary(profile), false);
  clearSelfUpdateState();
  assert.equal(existsSync(selfUpdateStateFile()), false);
  assert.equal(existsSync(`${selfUpdateStateFile()}.bak`), false);
});

test('account snapshot: atomic writes, .bak fallback preview and corrupt primary preservation', async () => {
  const { profile, home } = newProfile('account');
  writeSettings({ autoUpdate: false });
  resetReport('account');
  Object.assign(report, {
    startedAt: Date.now(),
    finishedAt: Date.now(),
    running: false,
    errors: [],
    plugins: [],
  });
  const account = {
    getState: async () => ({ status: 'credential-stored' }),
    getDeviceIdentity: async () => ({ userId: 'u-fixture', deviceId: 'd-fixture' }),
  };
  const ctx = {
    get: (name) => (name === 'deepseekAccount' ? account : undefined),
  };
  const first = await saveAccountSnapshot(ctx);
  assert.equal(first.ok, true);
  const second = await saveAccountSnapshot(ctx);
  assert.equal(second.ok, true);
  const file = accountSnapshotFile('u-fixture');
  assert.ok(file.startsWith(home));
  assert.equal(file.startsWith(profile), false);
  assert.ok(existsSync(`${file}.bak`));
  assert.equal(hasTemporary(dirname(file)), false);
  writeFileSync(file, '{broken');
  const preview = await previewAccount(ctx, { platform: 'win32', arch: 'x64' });
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.items, []);
  const third = await saveAccountSnapshot(ctx);
  assert.equal(third.ok, true);
  assert.ok(corruptFileFor(file));
  assert.equal(existsSync(`${file}.bak`), true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).format, 'dsh-updater/sync');
});

test('checkpoint metadata: corrupt primary uses .bak, unreadable primary is rejected, legacy meta restores', async () => {
  const { profile } = newProfile('checkpoint-meta');
  const name = '@scope/meta';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '2.0.0');
  const dir = checkpointDir(profile, checkpoint.id);
  await setCheckpointStatus(profile, checkpoint.id, 'restored', { restoredAt: 123 });
  writeFileSync(join(dir, 'checkpoint.json'), '{broken');
  const repaired = await getCheckpoint(profile, checkpoint.id);
  assert.equal(repaired.status, 'ready');
  assert.equal(JSON.parse(readFileSync(join(dir, 'checkpoint.json'), 'utf8')).status, 'ready');
  assert.ok(corruptFileFor(join(dir, 'checkpoint.json')));

  const corrupt = await seedCheckpoint(profile, '@scope/corrupt', '1.0.0', '2.0.0');
  const corruptDir = checkpointDir(profile, corrupt.id);
  writeFileSync(join(corruptDir, 'checkpoint.json'), '{broken');
  writeFileSync(join(corruptDir, 'checkpoint.json.bak'), '{broken too');
  assert.equal((await listCheckpoints(profile)).some((item) => item.id === corrupt.id), false);
  await assert.rejects(() => verifyCheckpoint(profile, corrupt.id), /恢复点不存在或元数据已损坏/);
  installPackage(profile, '@scope/corrupt', '2.0.0');
  writeDeclarations(profile, '@scope/corrupt', '2.0.0');
  const corruptRestore = await restorePoint(null, '@scope/corrupt', {
    id: corrupt.id,
    name: '@scope/corrupt',
    from: '1.0.0',
  });
  assert.equal(corruptRestore.ok, false);
  assert.equal(corruptRestore.error.includes('未改动当前安装'), true);
  assert.equal(await installedVersionOnDisk(profile, '@scope/corrupt'), '2.0.0');

  const directory = await seedCheckpoint(profile, '@scope/dir', '1.0.0', '2.0.0');
  const directoryDir = checkpointDir(profile, directory.id);
  await setCheckpointStatus(profile, directory.id, 'restored', { restoredAt: 123 });
  rmSync(join(directoryDir, 'checkpoint.json'));
  mkdirSync(join(directoryDir, 'checkpoint.json'));
  writeFileSync(join(directoryDir, 'checkpoint.json', 'keep.txt'), 'keep');
  await assert.rejects(() => getCheckpoint(profile, directory.id), /恢复点不存在或元数据已损坏/);
  assert.equal(readFileSync(join(directoryDir, 'checkpoint.json', 'keep.txt'), 'utf8'), 'keep');
  const directoryRestore = await restorePoint(null, '@scope/dir', {
    id: directory.id,
    name: '@scope/dir',
    from: '1.0.0',
  });
  assert.equal(directoryRestore.ok, false);
  assert.equal(readFileSync(join(directoryDir, 'checkpoint.json', 'keep.txt'), 'utf8'), 'keep');

  const legacy = await seedCheckpoint(profile, '@scope/legacy', '1.0.0', '2.0.0');
  const legacyDir = checkpointDir(profile, legacy.id);
  const meta = JSON.parse(readFileSync(join(legacyDir, 'checkpoint.json'), 'utf8'));
  delete meta.restore;
  delete meta.package.manifestSha256;
  meta.legacyField = 'ignored';
  writeFileSync(join(legacyDir, 'checkpoint.json'), `${JSON.stringify(meta, null, 2)}\n`);
  const legacyMeta = await getCheckpoint(profile, legacy.id);
  assert.equal(legacyMeta.from, '1.0.0');
  assert.equal('legacyField' in legacyMeta, false);
  await verifyCheckpoint(profile, legacy.id);
  installPackage(profile, '@scope/legacy', '2.0.0');
  writeDeclarations(profile, '@scope/legacy', '2.0.0');
  const legacyRestore = await restorePoint(null, '@scope/legacy', legacyMeta);
  assert.equal(legacyRestore.ok, true);
  assert.equal(await installedVersionOnDisk(profile, '@scope/legacy'), '1.0.0');
  assert.equal((await getCheckpoint(profile, legacy.id)).status, 'restored');
  assert.ok(existsSync(join(legacyDir, 'package', 'package.json')));
  assert.equal(JSON.parse(readFileSync(join(directoryDir, 'checkpoint.json.bak'), 'utf8')).id, directory.id);
});

test('restorePoint: name mismatch is rejected, versions inside the interval are blocked unless forced', async () => {
  const { profile } = newProfile('restore-guard');
  const name = '@scope/guard';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '3.0.0', 'v1');
  installPackage(profile, name, '2.0.0', 'v2');
  writeDeclarations(profile, name, '2.0.0');
  const blocked = await restorePoint(null, name, checkpoint);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.mode, 'blocked');
  assert.match(blocked.error, /位于恢复点 1\.0\.0 → 3\.0\.0 之间/);
  assert.equal(await installedVersionOnDisk(profile, name), '2.0.0');
  assert.equal(readFileSync(join(packageDir(profile, name), 'dist', 'index.js'), 'utf8').includes('v2'), true);

  installPackage(profile, '@scope/other', '1.0.0', 'other');
  const mismatched = await restorePoint(null, '@scope/other', checkpoint);
  assert.equal(mismatched.ok, false);
  assert.match(mismatched.error, /不匹配/);
  assert.equal(await installedVersionOnDisk(profile, '@scope/other'), '1.0.0');

  const forced = await restorePoint(null, name, checkpoint, null, { force: true });
  assert.equal(forced.ok, true);
  assert.equal(await installedVersionOnDisk(profile, name), '1.0.0');

  const newerProfile = newProfile('restore-newer').profile;
  const newer = await seedCheckpoint(newerProfile, '@scope/newer', '1.0.0', '2.0.0');
  installPackage(newerProfile, '@scope/newer', '3.0.0', 'v3');
  writeDeclarations(newerProfile, '@scope/newer', '3.0.0');
  const outside = await restorePoint(null, '@scope/newer', newer);
  assert.equal(outside.ok, true);
  assert.equal(await installedVersionOnDisk(newerProfile, '@scope/newer'), '1.0.0');
});

test('restorePoint: corrupt checkpoint files never report success or touch the installation', async () => {
  const { profile } = newProfile('restore-corrupt-backup');
  const name = '@scope/badbackup';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '2.0.0');
  writeFileSync(join(checkpointDir(profile, checkpoint.id), 'package', 'dist', 'index.js'), 'tampered');
  installPackage(profile, name, '2.0.0', 'v2');
  writeDeclarations(profile, name, '2.0.0');
  const result = await restorePoint(null, name, checkpoint);
  assert.equal(result.ok, false);
  assert.equal(result.error.includes('未改动当前安装'), true);
  assert.equal(result.restartRequired, false);
  assert.equal(await installedVersionOnDisk(profile, name), '2.0.0');
  assert.equal(readFileSync(join(packageDir(profile, name), 'dist', 'index.js'), 'utf8').includes('v2'), true);
  assert.equal((await getCheckpoint(profile, checkpoint.id)).status, 'needs-recovery');
});

test('action: safety point captures current state, records its id, and isolates from the update checkpoint', async () => {
  const { profile } = newProfile('action-safety');
  const name = '@scope/safety';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '2.0.0', 'marker-v1');
  installPackage(profile, name, '2.0.0', 'marker-v2');
  writeDeclarations(profile, name, '2.0.0');
  const env = { activation: {} };
  const ac = {
    manager: null,
    bundle: { name, version: '2.0.0', source: `npm:${name}@2.0.0` },
    requireApi: () => null,
  };
  const result = await restorePointAction(env, name, { id: checkpoint.id }, ac);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.status, 'restored-point');
  assert.equal(result.from, '2.0.0');
  assert.equal(result.to, '1.0.0');
  assert.equal(result.mode, 'verified-files');
  assert.ok(result.safetyId);
  assert.notEqual(result.safetyId, checkpoint.id);
  assert.equal(await installedVersionOnDisk(profile, name), '1.0.0');
  assert.equal(readFileSync(join(packageDir(profile, name), 'dist', 'index.js'), 'utf8').includes('marker-v1'), true);

  const safety = await getCheckpoint(profile, result.safetyId);
  assert.equal(safety.action, 'safety');
  assert.equal(safety.from, '2.0.0');
  assert.equal(safety.to, '1.0.0');
  assert.equal(safety.status, 'ready');
  assert.equal((await getCheckpoint(profile, checkpoint.id)).status, 'restored');
  const history = readUpdateHistory();
  assert.equal(history[0].kind, 'restore');
  assert.equal(history[0].from, '2.0.0');
  assert.equal(history[0].to, '1.0.0');
  assert.equal(history[0].checkpointId, result.safetyId);
  assert.ok(readSettings().ignoredVersions.includes(`${name}@2.0.0`));

  installPackage(profile, '@scope/elsewhere', '1.0.0', 'other');
  const cross = await restorePointAction(
    env,
    '@scope/elsewhere',
    { id: checkpoint.id },
    { ...ac, bundle: { name: '@scope/elsewhere', version: '1.0.0', source: 'npm:@scope/elsewhere@1.0.0' } },
  );
  assert.equal(cross.ok, false);
  assert.match(cross.error, /不属于这个插件/);
  assert.equal(await installedVersionOnDisk(profile, '@scope/elsewhere'), '1.0.0');

  // Restoring the safety point walks back to 2.0.0 and takes a new safety
  // point for the 1.0.0 installation.
  const backAc = {
    ...ac,
    bundle: { name, version: '1.0.0', source: `npm:${name}@1.0.0` },
  };
  const back = await restorePointAction(env, name, { id: result.safetyId }, backAc);
  assert.equal(back.ok, true, back.error);
  assert.equal(back.from, '1.0.0');
  assert.equal(back.to, '2.0.0');
  assert.ok(back.safetyId && back.safetyId !== result.safetyId);
  assert.equal(await installedVersionOnDisk(profile, name), '2.0.0');
  assert.equal(readFileSync(join(packageDir(profile, name), 'dist', 'index.js'), 'utf8').includes('marker-v2'), true);
  const backSafety = await getCheckpoint(profile, back.safetyId);
  assert.equal(backSafety.action, 'safety');
  assert.equal(backSafety.from, '1.0.0');
  assert.equal(backSafety.to, '2.0.0');
  assert.equal(readUpdateHistory()[0].checkpointId, back.safetyId);
  assert.equal(readUpdateHistory()[0].from, '1.0.0');
  assert.equal(readUpdateHistory()[0].to, '2.0.0');
});

test('action: cannot take a safety point -> abort before restore and leave files untouched', async () => {
  const { profile } = newProfile('action-no-safety');
  const name = '@scope/failguard';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '2.0.0');
  const installed = packageDir(profile, name);
  installPackage(profile, name, '2.0.0', 'marker-v2');
  const real = join(profile, 'real-failguard');
  renameSync(installed, real);
  let linked = true;
  try {
    symlinkSync(real, installed, 'junction');
  } catch {
    linked = false;
  }
  if (!linked) {
    console.log('  (junction creation unavailable; safety-point failure path skipped)');
    return;
  }
  const env = { activation: {} };
  const ac = {
    manager: null,
    bundle: { name, version: '2.0.0', source: `npm:${name}@2.0.0` },
    requireApi: () => null,
  };
  const result = await restorePointAction(env, name, { id: checkpoint.id }, ac);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /无法为当前安装创建保护恢复点/);
  assert.equal(JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')).version, '2.0.0');
  assert.equal(existsSync(join(real, 'dist', 'index.js')), true);
  assert.equal((await listCheckpoints(profile, { name })).length, 1);
});

test('restore: unrelated YAML drift produces partial, keeps conflict bytes and blocks false success', async () => {
  const { profile } = newProfile('restore-partial');
  const name = '@scope/partial';
  installPackage(profile, name, '1.0.0', 'marker-v1');
  writeFileSync(
    join(profile, 'package.json'),
    `${JSON.stringify({
      name: 'fixture-profile',
      private: true,
      dependencies: { [name]: '1.0.0', 'left-pad': '1.0.0' },
    }, null, 2)}\n`,
  );
  writeFileSync(
    join(profile, 'cordis.patch.yml'),
    `- id: partial\n  name: '${name}'\n  disabled: false\n- id: keepme\n  name: 'left-pad'\n  disabled: false\n`,
  );
  const lockFor = (targetVersion, otherVersion) =>
    `lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      '${name}':\n        specifier: ${targetVersion}\n        version: ${targetVersion}\n      left-pad:\n        specifier: ${otherVersion}\n        version: ${otherVersion}\n`;
  writeFileSync(join(profile, 'pnpm-lock.yaml'), lockFor('1.0.0', '1.0.0'));
  const checkpoint = await createCheckpoint({
    profileDir: profile,
    name,
    expectedFrom: '1.0.0',
    to: '2.0.0',
    action: 'update',
    kind: 'registry',
    sourceSpec: `npm:${name}@1.0.0`,
  });

  installPackage(profile, name, '2.0.0', 'marker-v2');
  writeFileSync(
    join(profile, 'package.json'),
    `${JSON.stringify({
      name: 'fixture-profile',
      private: true,
      dependencies: { [name]: '2.0.0', 'left-pad': '2.0.0' },
    }, null, 2)}\n`,
  );
  writeFileSync(
    join(profile, 'cordis.patch.yml'),
    `- id: partial\n  name: '${name}'\n  disabled: true\n- id: keepme\n  name: 'left-pad'\n  disabled: false\n`,
  );
  writeFileSync(join(profile, 'pnpm-lock.yaml'), lockFor('2.0.0', '2.0.0'));

  const partial = await restorePoint(null, name, checkpoint);
  assert.equal(partial.ok, false);
  assert.equal(partial.mode, 'partial');
  assert.equal(partial.outcome, 'partial');
  assert.equal(partial.partial, true);
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.skipped, ['pnpm-lock.yaml']);
  assert.match(partial.error, /pnpm-lock\.yaml/);

  assert.equal(await installedVersionOnDisk(profile, name), '1.0.0');
  assert.equal(readFileSync(join(packageDir(profile, name), 'dist', 'index.js'), 'utf8').includes('marker-v1'), true);
  const packageJson = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
  assert.equal(packageJson.dependencies[name], '1.0.0');
  assert.equal(packageJson.dependencies['left-pad'], '2.0.0');
  assert.equal(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8').includes('disabled: false'), true);
  assert.equal(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8').includes('disabled: true'), false);
  const currentLock = readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8');
  assert.equal(currentLock.includes('left-pad:\n        specifier: 2.0.0'), true);
  assert.equal(currentLock.includes(`'${name}':\n        specifier: 2.0.0`), true);

  const state = await getCheckpoint(profile, checkpoint.id);
  assert.equal(state.status, 'needs-recovery');
  assert.equal(state.restore?.state, 'partial');
  assert.deepEqual(state.restore?.skipped, ['pnpm-lock.yaml']);
  assert.ok(existsSync(join(checkpointDir(profile, checkpoint.id), 'restore-backup')));
  assert.equal(existsSync(join(checkpointDir(profile, checkpoint.id), 'restore-journal.json')), false);
  const inspect = await inspectRestoreState(profile, checkpoint.id);
  assert.equal(inspect.status, 'needs-recovery');
  const recovery = await recoverInterruptedRestore(profile, checkpoint.id);
  assert.equal(recovery.ok, false);
  assert.equal(recovery.partial, true);
  assert.equal((await restoreCheckpointFiles(profile, checkpoint.id).catch((error) => error)).outcome, 'partial');

  // Once the conflicting declaration agrees with the checkpoint target, the
  // retry finishes and clears the partial marker/backup.
  writeFileSync(join(profile, 'pnpm-lock.yaml'), lockFor('1.0.0', '2.0.0'));
  const retried = await restorePoint(null, name, await getCheckpoint(profile, checkpoint.id));
  assert.equal(retried.ok, true, retried.error);
  assert.equal((await getCheckpoint(profile, checkpoint.id)).status, 'restored');
  assert.equal(existsSync(join(checkpointDir(profile, checkpoint.id), 'restore-backup')), false);
  const packed = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
  assert.equal(packed.dependencies[name], '1.0.0');
  assert.equal(packed.dependencies['left-pad'], '2.0.0');
});

test('restore: interrupted journal is reported, recovered by rollback, and retried without stale state', async () => {
  const { profile } = newProfile('restore-interrupted');
  const name = '@scope/journal';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '2.0.0', 'marker-v1');
  const installed = packageDir(profile, name);
  const cpDir = checkpointDir(profile, checkpoint.id);
  installPackage(profile, name, '2.0.0', 'marker-v2');
  writeDeclarations(profile, name, '2.0.0');
  const originalDigest = treeDigest(installed);

  const simulateInterrupted = (phase) => {
    rmSync(join(cpDir, 'restore-backup'), { recursive: true, force: true });
    mkdirSync(join(cpDir, 'restore-backup'), { recursive: true });
    renameSync(installed, join(cpDir, 'restore-backup', 'package'));
    cpSync(join(cpDir, 'package'), installed, { recursive: true });
    writeJournal(cpDir, checkpoint.id, name, {
      phase,
      previousStatus: 'ready',
      previousRestore: null,
      previousRestoredAt: null,
      originalDigest,
      nonce: 'abcd1234',
      declarations: [],
      skipped: [],
    });
  };

  simulateInterrupted('replacing-package');
  const inspected = await inspectRestoreState(profile, checkpoint.id);
  assert.equal(inspected.status, 'needs-recovery');
  assert.equal(inspected.restore?.state, 'interrupted');
  assert.equal(inspected.restore?.phase, 'replacing-package');
  assert.equal(inspected.journal?.phase, 'replacing-package');
  assert.equal((await getCheckpoint(profile, checkpoint.id)).status, 'needs-recovery');
  assert.equal(await installedVersionOnDisk(profile, name), '1.0.0');

  const recovered = await recoverInterruptedRestore(profile, checkpoint.id);
  assert.equal(recovered.ok, true, recovered.error);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.status, 'ready');
  assert.equal(await installedVersionOnDisk(profile, name), '2.0.0');
  assert.equal(readFileSync(join(installed, 'dist', 'index.js'), 'utf8').includes('marker-v2'), true);
  assert.equal(existsSync(join(cpDir, 'restore-journal.json')), false);
  assert.equal(existsSync(join(cpDir, 'restore-backup')), false);
  const afterRecovery = await getCheckpoint(profile, checkpoint.id);
  assert.equal(afterRecovery.status, 'ready');
  assert.equal('restore' in afterRecovery, false);

  simulateInterrupted('replacing-package');
  const retried = await restorePoint(null, name, await getCheckpoint(profile, checkpoint.id));
  assert.equal(retried.ok, true, retried.error);
  assert.equal(retried.mode, 'verified-files');
  assert.equal(await installedVersionOnDisk(profile, name), '1.0.0');
  assert.equal(JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dependencies[name], '1.0.0');
  assert.equal((await getCheckpoint(profile, checkpoint.id)).status, 'restored');
  assert.equal(existsSync(join(cpDir, 'restore-journal.json')), false);
  assert.equal(existsSync(join(cpDir, 'restore-backup')), false);
});

test('restore: manager success after an interrupted journal clears it instead of staying needs-recovery', async () => {
  const { profile } = newProfile('restore-manager-journal');
  const name = '@scope/mgr';
  const checkpoint = await seedCheckpoint(profile, name, '1.0.0', '2.0.0', 'mgr-v1');
  const installed = packageDir(profile, name);
  const cpDir = checkpointDir(profile, checkpoint.id);
  installPackage(profile, name, '2.0.0', 'mgr-v2');
  writeDeclarations(profile, name, '2.0.0');
  const originalDigest = treeDigest(installed);
  mkdirSync(join(cpDir, 'restore-backup'), { recursive: true });
  renameSync(installed, join(cpDir, 'restore-backup', 'package'));
  cpSync(join(cpDir, 'package'), installed, { recursive: true });
  writeDeclarations(profile, name, '1.0.0');
  writeJournal(cpDir, checkpoint.id, name, {
    phase: 'verifying',
    previousStatus: 'ready',
    previousRestore: null,
    previousRestoredAt: null,
    originalDigest,
    nonce: 'abcd1234',
    declarations: [],
    skipped: [],
  });
  const effective = await getCheckpoint(profile, checkpoint.id);
  assert.equal(effective.status, 'needs-recovery');
  const manager = {
    removeBundle: async () => ({ application: 'applied' }),
    installBundle: async () => ({ application: 'applied' }),
  };
  const bundle = { name, version: '1.0.0', source: `npm:${name}@1.0.0` };
  const result = await restorePoint(manager, name, effective, bundle);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.mode, 'package-manager');
  assert.equal(result.warning, undefined);
  const finalMeta = await getCheckpoint(profile, checkpoint.id);
  assert.equal(finalMeta.status, 'restored');
  assert.equal(finalMeta.restore?.state, 'restored');
  assert.equal(existsSync(join(cpDir, 'restore-journal.json')), false);
  assert.equal(existsSync(join(cpDir, 'restore-backup')), false);
  assert.equal(await installedVersionOnDisk(profile, name), '1.0.0');
});

let failures = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}`);
    console.error(error?.stack || error);
  }
}
rmSync(tempRoot, { recursive: true, force: true });
if (failures > 0) {
  console.error(`${failures} of ${tests.length} state reliability tests failed`);
  process.exitCode = 1;
} else {
  console.log(`All ${tests.length} state reliability tests passed`);
}
