import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const profile = mkdtempSync(join(tmpdir(), 'dshu-recovery-audit-'));
process.env.DSH_PROFILE_DIR = profile;
const outside = mkdtempSync(join(tmpdir(), 'dshu-recovery-outside-'));
const writePkg = (name, version, files) => {
  const dir = join(profile, 'node_modules', name);
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
  writeFileSync(join(dir, 'dist', 'index.js'), files);
  return dir;
};
const pkg = writePkg('alpha', '1.2.3', 'export const good = true;\n');
writeFileSync(join(outside, 'external.txt'), 'outside\n');
const linkPath = join(pkg, 'linked-outside');
let linked = false;
try {
  symlinkSync(outside, linkPath, 'junction');
  linked = true;
} catch (error) {
  console.log(`SKIP junction creation unavailable: ${error.code || error.message}`);
}
writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { alpha: '1.2.3' } }));
writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');

const checkpoints = await import('../lib/checkpoints.js');
let checkpoint;
try {
  checkpoint = await checkpoints.createCheckpoint({
    profileDir: profile,
    name: 'alpha',
    expectedFrom: '1.2.3',
    to: '2.0.0',
    kind: 'registry',
    sourceSpec: 'npm:alpha@1.2.3',
  });
  assert.equal(checkpoint.status, 'ready');
  assert.equal(checkpoint.package.bytes, Buffer.byteLength('export const good = true;\n') + Buffer.byteLength(JSON.stringify({ name: 'alpha', version: '1.2.3' })));
  if (linked) assert.equal(checkpoint.package.files, 3, 'junction entry is counted as an entry but not as file bytes');
  assert.equal((await checkpoints.verifyCheckpoint(profile, checkpoint.id)).id, checkpoint.id);
  assert.equal(await checkpoints.installedMatchesCheckpoint(profile, 'alpha', checkpoint.id), true);
  if (linked) {
    const backupLink = join(profile, 'dsh-updater-checkpoints', checkpoint.id, 'package', 'linked-outside');
    assert.equal(existsSync(join(backupLink, 'external.txt')), true, 'link target remains reachable in snapshot');
  }
  console.log('PASS checkpoint preserves symlinked entries and verifies them');
} catch (error) {
  console.error('FAIL checkpoint symlink:');
  console.error(error);
  process.exitCode = 1;
}

try {
  const { internals } = await import('../lib/index.js');
  assert.equal(typeof internals.restorePoint, 'function');

  // 1) The package manager claims success and writes the right version string,
  // but leaves a corrupted package tree. restorePoint must detect this and
  // fall back to the verified files, never report package-manager recovery.
  writeFileSync(join(pkg, 'dist', 'index.js'), 'export const good = false; // corrupted same-version install\n');
  let calls = 0;
  const manager = {
    async removeBundle() {
      calls += 1;
      rmSync(pkg, { recursive: true, force: true });
      return { application: 'applied' };
    },
    async installBundle(spec) {
      calls += 1;
      assert.equal(spec, 'alpha@1.2.3');
      const dir = writePkg('alpha', '1.2.3', 'export const good = false; // manager wrote wrong bytes\n');
      assert.ok(dir);
      return { application: 'applied' };
    },
  };
  const bundle = { name: 'alpha', version: '2.0.0', source: 'npm:alpha@2.0.0' };
  const result = await internals.restorePoint(manager, 'alpha', checkpoint, bundle);
  assert.equal(calls, 2, 'manager attempted package restore');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.mode, 'verified-files', 'mismatched manager result must fall back to verified files');
  assert.equal(readFileSync(join(pkg, 'dist', 'index.js'), 'utf8'), 'export const good = true;\n');
  assert.equal((await checkpoints.listCheckpoints(profile)).find((item) => item.id === checkpoint.id).status, 'restored');
  console.log('PASS corrupted same-version manager recovery falls back to verified files');

  // 2) Package is already exact, but a declaration changed after the snapshot.
  // A manual restore must still restore configuration even when no package
  // files need to be reinstalled.
  writeFileSync(join(profile, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n# drifted declaration\n');
  assert.equal(await checkpoints.declarationsMatchCheckpoint(profile, checkpoint.id), false);
  const result2 = await internals.restorePoint(null, 'alpha', checkpoint, bundle);
  assert.equal(result2.ok, true, JSON.stringify(result2));
  assert.equal(result2.mode, 'verified-files');
  assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), 'lockfileVersion: 9\n');
  assert.equal(await checkpoints.declarationsMatchCheckpoint(profile, checkpoint.id), true);
  console.log('PASS declaration-only drift is repaired instead of reporting already-present');
} catch (error) {
  console.error('FAIL restorePoint verification:');
  console.error(error);
  process.exitCode = 1;
} finally {
  rmSync(profile, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}
