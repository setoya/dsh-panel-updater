import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCheckpoint,
  declarationsMatchCheckpoint,
  declarationsSatisfiedByCheckpoint,
} from '../lib/checkpoints.js';
import { restoreCheckpointFiles, restorePoint } from '../lib/restore.js';

const NAME = 'review-pkg';
const OLD = '1.0.0';
const NEW = '2.0.0';

function scaffold() {
  const profile = mkdtempSync(join(tmpdir(), 'dshu-restore-review-'));
  const pkg = join(profile, 'node_modules', NAME);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: NAME, version: OLD, dsh: { bundle: {} } }, null, 2));
  writeFileSync(join(pkg, 'index.js'), 'export const version = "1.0.0";\n');
  return profile;
}

function updateInstalled(profile) {
  const pkg = join(profile, 'node_modules', NAME);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: NAME, version: NEW, dsh: { bundle: {} } }, null, 2));
  writeFileSync(join(pkg, 'index.js'), 'export const version = "2.0.0";\n');
  writeFileSync(join(pkg, 'added-in-new.js'), 'new file\n');
}

function installedVersion(profile) {
  return JSON.parse(readFileSync(join(profile, 'node_modules', NAME, 'package.json'), 'utf8')).version;
}

function checkpointOf(profile, meta) {
  return join(profile, 'dsh-updater-checkpoints', meta.id);
}

async function makeCheckpoint(profile) {
  return createCheckpoint({
    profileDir: profile,
    name: NAME,
    expectedFrom: OLD,
    to: NEW,
    action: 'update',
    kind: 'registry',
    sourceSpec: `npm:${NAME}@${OLD}`,
  });
}

const passed = [];
function pass(label) {
  passed.push(label);
  console.log(`PASS restore-review: ${label}`);
}

// 1. A shared package.json that did not exist at checkpoint time is created later.
// Only the target plugin's entries are removed; other plugins and fields stay.
{
  const profile = scaffold();
  try {
    const c = await makeCheckpoint(profile);
    assert.ok(c.absentDeclarations.includes('package.json'), 'package.json must be recorded as absent');
    assert.deepEqual(c.configHashes, {});
    updateInstalled(profile);
    writeFileSync(
      join(profile, 'package.json'),
      JSON.stringify({
        name: 'profile',
        private: true,
        dependencies: { [NAME]: NEW, 'other-pkg': '3.1.4' },
        devDependencies: { [NAME]: '^2.0.0', 'keep-dev': '1.0.0' },
        customField: { keep: 'yes' },
      }, null, 2),
    );
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), false);
    assert.equal(await declarationsMatchCheckpoint(profile, c.id), false);
    const result = await restoreCheckpointFiles(profile, c.id);
    assert.equal(result.ok, true);
    assert.equal(result.complete, true);
    assert.equal(result.outcome, 'restored');
    assert.equal(installedVersion(profile), OLD);
    assert.equal(existsSync(join(profile, 'node_modules', NAME, 'added-in-new.js')), false);
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
    assert.equal(Object.prototype.hasOwnProperty.call(manifest.dependencies ?? {}, NAME), false);
    assert.equal(Object.prototype.hasOwnProperty.call(manifest.devDependencies ?? {}, NAME), false);
    assert.equal(manifest.dependencies['other-pkg'], '3.1.4');
    assert.equal(manifest.devDependencies['keep-dev'], '1.0.0');
    assert.deepEqual(manifest.customField, { keep: 'yes' });
    assert.equal(manifest.name, 'profile');
    assert.equal(manifest.private, true);
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), true);
    assert.equal(await declarationsMatchCheckpoint(profile, c.id), false);
    pass('new package.json keeps other plugins and unrelated fields');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

// 2. Newly created YAML declaration files are merged by removing only target entries.
{
  const profile = scaffold();
  try {
    const c = await makeCheckpoint(profile);
    updateInstalled(profile);
    writeFileSync(
      join(profile, 'cordis.yml'),
      [
        'plugins:',
        '  other-plugin:',
        '    enabled: true',
        `  ${NAME}:`,
        '    enabled: true',
        '  another-plugin:',
        '    mode: safe',
        '',
      ].join('\n'),
    );
    writeFileSync(
      join(profile, 'pnpm-workspace.yaml'),
      ['packages:', '  - other-pkg', `  - ${NAME}`, '  - third-pkg', ''].join('\n'),
    );
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), false);
    const result = await restoreCheckpointFiles(profile, c.id);
    assert.equal(result.ok, true);
    assert.equal(result.complete, true);
    assert.deepEqual([...result.declarations].sort(), ['cordis.yml', 'pnpm-workspace.yaml']);
    const cordis = readFileSync(join(profile, 'cordis.yml'), 'utf8');
    assert.equal(cordis.includes(NAME), false);
    assert.match(cordis, /other-plugin:\n\s+enabled: true/);
    assert.match(cordis, /another-plugin:\n\s+mode: safe/);
    assert.match(cordis, /^plugins:$/m);
    const workspace = readFileSync(join(profile, 'pnpm-workspace.yaml'), 'utf8');
    assert.equal(workspace.includes(NAME), false);
    assert.match(workspace, /other-pkg/);
    assert.match(workspace, /third-pkg/);
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), true);
    pass('new YAML declarations remove only target entries');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

// 3. A lock file that appears after the checkpoint cannot be merged safely.
// The restore must report partial, keep the lock file untouched, keep the
// backup, mark the checkpoint for recovery, and never claim complete success.
{
  const profile = scaffold();
  try {
    const c = await makeCheckpoint(profile);
    updateInstalled(profile);
    const lockText = [
      'lockfileVersion: 9.0',
      'importers:',
      '  .:',
      '    dependencies:',
      `      ${NAME}:`,
      `        specifier: npm:${NAME}@${NEW}`,
      `        version: ${NEW}`,
      '      other-pkg:',
      '        specifier: ^3.0.0',
      '        version: 3.1.4',
      '',
    ].join('\n');
    writeFileSync(join(profile, 'pnpm-lock.yaml'), lockText);
    // restorePoint reads the profile from DSH_PROFILE_DIR.
    const previousProfile = process.env.DSH_PROFILE_DIR;
    process.env.DSH_PROFILE_DIR = profile;
    let point;
    try {
      point = await restorePoint(null, NAME, c, null);
    } finally {
      if (previousProfile === undefined) delete process.env.DSH_PROFILE_DIR;
      else process.env.DSH_PROFILE_DIR = previousProfile;
    }
    assert.equal(point.ok, false);
    assert.equal(point.mode, 'partial');
    assert.equal(point.partial, true);
    assert.equal(point.complete, false);
    assert.ok(Array.isArray(point.skipped) && point.skipped.includes('pnpm-lock.yaml'));
    assert.equal(installedVersion(profile), OLD);
    assert.equal(readFileSync(join(profile, 'pnpm-lock.yaml'), 'utf8'), lockText);
    const meta = JSON.parse(readFileSync(join(checkpointOf(profile, c), 'checkpoint.json'), 'utf8'));
    assert.equal(meta.status, 'needs-recovery');
    assert.equal(meta.restore?.state, 'partial');
    assert.equal(existsSync(join(checkpointOf(profile, c), 'restore-backup')), true);
    assert.equal(existsSync(join(checkpointOf(profile, c), 'restore-journal.json')), false);
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), false);
    pass('new lock file conflict reports partial without deleting shared file');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

// 4. An existing package.json with unrelated changes is merged only for the target.
{
  const profile = scaffold();
  try {
    writeFileSync(
      join(profile, 'package.json'),
      JSON.stringify({
        name: 'profile',
        dependencies: { [NAME]: OLD, 'other-pkg': '1.0.0' },
        devDependencies: { keep: '0.1.0' },
        customField: 'keep',
      }, null, 2),
    );
    const c = await makeCheckpoint(profile);
    assert.ok(Object.prototype.hasOwnProperty.call(c.configHashes, 'package.json'));
    assert.equal(c.absentDeclarations.includes('package.json'), false);
    updateInstalled(profile);
    writeFileSync(
      join(profile, 'package.json'),
      JSON.stringify({
        name: 'profile',
        dependencies: { [NAME]: NEW, 'other-pkg': '2.5.0' },
        devDependencies: { keep: '0.1.0' },
        customField: 'keep',
        extraField: 'added later',
      }, null, 2),
    );
    const result = await restoreCheckpointFiles(profile, c.id);
    assert.equal(result.ok, true);
    assert.equal(result.complete, true);
    assert.deepEqual(result.declarations, ['package.json']);
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'));
    assert.equal(manifest.dependencies[NAME], OLD);
    assert.equal(manifest.dependencies['other-pkg'], '2.5.0');
    assert.equal(manifest.devDependencies.keep, '0.1.0');
    assert.equal(manifest.extraField, 'added later');
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), true);
    pass('existing package.json merges only target dependencies');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

// 5. A newly created declaration file without any target entry is left alone.
{
  const profile = scaffold();
  try {
    const c = await makeCheckpoint(profile);
    updateInstalled(profile);
    const cordisText = 'plugins:\n  other-plugin:\n    enabled: true\n';
    writeFileSync(join(profile, 'cordis.yml'), cordisText);
    const result = await restoreCheckpointFiles(profile, c.id);
    assert.equal(result.ok, true);
    assert.equal(result.complete, true);
    assert.deepEqual(result.declarations, []);
    assert.equal(readFileSync(join(profile, 'cordis.yml'), 'utf8'), cordisText);
    assert.equal(await declarationsSatisfiedByCheckpoint(profile, c.id), true);
    pass('unrelated new declaration file is preserved');
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

console.log(`PASS restore-review: ${passed.length} scenarios`);
