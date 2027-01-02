import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCheckpoint,
  listCheckpoints,
  verifyCheckpoint,
  deleteCheckpoint,
  setCheckpointStatus,
  installedMatchesCheckpoint,
  installedVersionOnDisk,
} from '../lib/checkpoints.js';
import { restoreCheckpointFiles } from '../lib/restore.js';

const profile = mkdtempSync(join(tmpdir(), 'dshu-checkpoints-'));
try {
  const pkg = join(profile, 'node_modules', '@scope', 'demo');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@scope/demo', version: '1.2.3' }));
  writeFileSync(join(pkg, 'dist', 'index.js'), 'export const answer = 42;\n');
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { '@scope/demo': '1.2.3' } }));
  writeFileSync(join(profile, 'cordis.patch.yml'), "- id: example\n  name: '@scope/demo'\n  disabled: false\n");
  assert.equal(await installedVersionOnDisk(profile, '@scope/demo'), '1.2.3');

  const checkpoint = await createCheckpoint({
    profileDir: profile,
    name: '@scope/demo',
    expectedFrom: '1.2.3',
    to: '2.0.0',
    action: 'update',
    kind: 'registry',
    sourceSpec: 'https://user:secret@example.test/@scope/demo@1.2.3',
  });
  assert.equal(checkpoint.from, '1.2.3');
  assert.equal(checkpoint.package.files, 2);
  assert.ok(!checkpoint.sourceSpec.includes('secret'));
  assert.deepEqual(Object.keys(checkpoint.configHashes).sort(), ['cordis.patch.yml', 'package.json']);
  assert.equal((await listCheckpoints(profile, { name: '@scope/demo' })).length, 1);
  assert.equal((await verifyCheckpoint(profile, checkpoint.id)).id, checkpoint.id);
  assert.equal(await installedMatchesCheckpoint(profile, '@scope/demo', checkpoint.id), true);

  // Simulate a partially installed, broken newer version and changed declarations.
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@scope/demo', version: '2.0.0' }));
  writeFileSync(join(pkg, 'dist', 'index.js'), 'throw new Error("broken update");\n');
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { '@scope/demo': '2.0.0' } }));
  writeFileSync(join(profile, 'cordis.patch.yml'), "- id: example\n  name: '@scope/demo'\n  disabled: true\n");

  // A damaged backup is rejected before touching the installed version.
  const backup = join(profile, 'dsh-updater-checkpoints', checkpoint.id, 'package', 'dist', 'index.js');
  const originalBackup = readFileSync(backup);
  writeFileSync(backup, 'tampered\n');
  await assert.rejects(() => restoreCheckpointFiles(profile, checkpoint.id), /校验失败/);
  assert.equal(await installedVersionOnDisk(profile, '@scope/demo'), '2.0.0');
  assert.equal(await installedMatchesCheckpoint(profile, '@scope/demo', checkpoint.id), false, 'same digest must fail on a partial install');
  writeFileSync(backup, originalBackup);

  const restored = await restoreCheckpointFiles(profile, checkpoint.id);
  assert.equal(restored.version, '1.2.3');
  assert.deepEqual(restored.declarations.sort(), ['cordis.patch.yml', 'package.json']);
  assert.equal(await installedVersionOnDisk(profile, '@scope/demo'), '1.2.3');
  assert.match(readFileSync(join(pkg, 'dist', 'index.js'), 'utf8'), /answer = 42/);
  assert.match(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'), /disabled: false/);
  assert.equal((await listCheckpoints(profile))[0].status, 'restored');
  assert.equal(await installedMatchesCheckpoint(profile, '@scope/demo', checkpoint.id), true);
  // A matching package.json version with damaged runtime files is not "already restored".
  writeFileSync(join(pkg, 'dist', 'index.js'), 'throw new Error("same-version corruption");\n');
  assert.equal(await installedMatchesCheckpoint(profile, '@scope/demo', checkpoint.id), false);
  writeFileSync(join(pkg, 'dist', 'index.js'), 'export const answer = 42;\n');
  assert.equal(await installedMatchesCheckpoint(profile, '@scope/demo', checkpoint.id), true);
  assert.equal(await installedMatchesCheckpoint(profile, '@scope/other', checkpoint.id), false);

  // A failed safety snapshot must never look successful.
  await assert.rejects(
    () => createCheckpoint({ profileDir: profile, name: '@scope/demo', expectedFrom: '9.9.9', to: '10.0.0' }),
    /不一致/,
  );

  // Pinned recovery points are not silently deleted by normal cleanup.
  await setCheckpointStatus(profile, checkpoint.id, 'needs-recovery');
  await assert.rejects(() => deleteCheckpoint(profile, checkpoint.id), /确认放弃恢复点/);
  for (let i = 0; i < 9; i += 1) {
    await createCheckpoint({ profileDir: profile, name: '@scope/demo', expectedFrom: '1.2.3', action: 'safety' });
  }
  const retained = await listCheckpoints(profile);
  assert.equal(retained.length, 8, 'prune must keep at most eight restore points');
  assert.ok(retained.some((item) => item.id === checkpoint.id), 'needs-recovery point must survive pruning');
  console.log(`PASS checkpoints: snapshot, installed-file identity, tamper rejection, declarations, restore and bounded retention (${profile})`);
} finally {
  rmSync(profile, { recursive: true, force: true });
}
