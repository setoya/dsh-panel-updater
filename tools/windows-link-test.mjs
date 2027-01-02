import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createCheckpoint, verifyCheckpoint } from '../lib/checkpoints.js';

const isWindows = process.platform === 'win32';
const NAME = 'link-pkg';
const moduleUrl = pathToFileURL(join(import.meta.dirname, '..', 'lib', 'checkpoints.js')).href;

function scaffold() {
  const profile = mkdtempSync(join(tmpdir(), 'dshu-windows-link-'));
  const pkg = join(profile, 'node_modules', NAME);
  const outside = join(profile, 'outside');
  mkdirSync(join(pkg, 'nested'), { recursive: true });
  mkdirSync(join(pkg, 'assets'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: NAME, version: '1.0.0', dsh: { bundle: {} } }, null, 2));
  writeFileSync(join(pkg, 'index.js'), 'export default {};\n');
  writeFileSync(join(pkg, 'assets', 'data.txt'), 'bundled data\n');
  writeFileSync(join(pkg, 'nested', 'inner.txt'), 'nested data\n');
  writeFileSync(join(outside, 'secret.txt'), 'outside data\n');
  return { profile, pkg, outside };
}

function checkpointOptions(profile) {
  return {
    profileDir: profile,
    name: NAME,
    expectedFrom: '1.0.0',
    to: '2.0.0',
    action: 'update',
    kind: 'registry',
    sourceSpec: `npm:${NAME}@1.0.0`,
  };
}

// 1. Junction/directory link inside the package is copied as a link, never dereferenced.
{
  const { profile, pkg, outside } = scaffold();
  try {
    const dirLink = join(pkg, 'nested', 'external');
    symlinkSync(outside, dirLink, isWindows ? 'junction' : 'dir');
    let fileLink = null;
    try {
      fileLink = join(pkg, 'alias.txt');
      symlinkSync('index.js', fileLink, 'file');
    } catch (error) {
      fileLink = null;
      if (!isWindows || !['EPERM', 'EACCES', 'UNKNOWN'].includes(error?.code)) throw error;
      console.log('SKIP windows-link: file symlink needs privilege here; junction scenario still exercised');
    }
    let relativeDirLink = null;
    if (!isWindows) {
      relativeDirLink = join(pkg, 'nested', 'rel-assets');
      symlinkSync('../assets', relativeDirLink, 'dir');
    }
    const expectedFiles = 4 + 1 + (fileLink ? 1 : 0) + (relativeDirLink ? 1 : 0);
    const meta = await createCheckpoint(checkpointOptions(profile));
    assert.equal(meta.package.files, expectedFiles);
    await verifyCheckpoint(profile, meta.id);
    const backupRoot = join(profile, 'dsh-updater-checkpoints', meta.id);
    const backupLink = join(backupRoot, 'package', 'nested', 'external');
    assert.equal(lstatSync(backupLink).isSymbolicLink(), true, 'backup link must remain a link');
    assert.equal(readlinkSync(backupLink), readlinkSync(dirLink));
    // The outside directory is reachable through the link but its contents were not copied in.
    assert.equal(readFileSync(join(backupLink, 'secret.txt'), 'utf8'), 'outside data\n');
    assert.equal(existsSync(join(backupRoot, 'package', 'secret.txt')), false);
    assert.equal(readdirSync(join(backupRoot, 'package')).includes('secret.txt'), false);
    if (fileLink) {
      const backupFileLink = join(backupRoot, 'package', 'alias.txt');
      assert.equal(lstatSync(backupFileLink).isSymbolicLink(), true);
      assert.equal(readlinkSync(backupFileLink), 'index.js');
    }
    if (relativeDirLink) {
      const backupRelative = join(backupRoot, 'package', 'nested', 'rel-assets');
      assert.equal(lstatSync(backupRelative).isSymbolicLink(), true);
      assert.equal(readlinkSync(backupRelative), '../assets');
    }
    console.log('PASS windows-link: junction/dir link copied without dereference or external content');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

// 2. Simulate a platform that can create the source junction but cannot create the
// link inside the checkpoint (EPERM). Creation must fail clearly, retry nothing,
// leave no .partial-* staging directory, and never store a dereferenced copy.
{
  const { profile } = scaffold();
  try {
    const dirLink = join(profile, 'node_modules', NAME, 'nested', 'external');
    symlinkSync(join(profile, 'outside'), dirLink, isWindows ? 'junction' : 'dir');
    const child = `
      import fsp from 'node:fs/promises';
      const calls = [];
      fsp.symlink = async (...args) => {
        calls.push(args[2] ?? 'default');
        const error = new Error('EPERM: operation not permitted, symlink');
        error.code = 'EPERM';
        throw error;
      };
      const { createCheckpoint } = await import(process.env.LINK_TEST_MODULE);
      try {
        await createCheckpoint(JSON.parse(process.env.LINK_TEST_OPTIONS));
        console.log(JSON.stringify({ ok: true, calls }));
      } catch (error) {
        console.log(JSON.stringify({ ok: false, calls, message: error?.message, code: error?.code, linkStorage: error?.linkStorage }));
      }
    `;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
      encoding: 'utf8',
      env: {
        ...process.env,
        LINK_TEST_MODULE: moduleUrl,
        LINK_TEST_OPTIONS: JSON.stringify(checkpointOptions(profile)),
      },
    });
    assert.equal(run.status, 0, `child failed: ${run.stderr}`);
    const result = JSON.parse(run.stdout.trim().split('\n').pop());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'EPERM');
    assert.equal(result.linkStorage, true);
    assert.match(result.message, /无法在恢复点中安全保留链接/);
    assert.ok(result.calls.length >= 1);
    const root = join(profile, 'dsh-updater-checkpoints');
    const entries = existsSync(root) ? readdirSync(root) : [];
    assert.deepEqual(entries, [], `no staging or checkpoint may remain, found: ${entries.join(', ')}`);
    console.log(`PASS windows-link: EPERM link copy rejected clearly with no staging leftovers (calls=${result.calls.join(',')})`);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

console.log('PASS windows-link: link-copy safety scenarios');
