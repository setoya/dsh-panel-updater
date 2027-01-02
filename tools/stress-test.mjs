import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { safeSpec } from '../lib/checkpoints.js';
import {
  createCheckpoint,
  deleteCheckpoint,
  installedMatchesCheckpoint,
  verifyCheckpoint,
} from '../lib/checkpoints.js';
import { restoreCheckpointFiles } from '../lib/restore.js';
import { internals } from '../lib/index.js';

// Deterministic pseudo-random corpus: failures are reproducible from the seed.
let seed = 0x5eedc0de;
function random() {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (values) => values[Math.floor(random() * values.length)];
const randomText = (length) => {
  const alphabet = 'abcXYZ0123456789:/\\\\@?#&%=_.-+~ \t\r\n\'"<>[]{}|^`$;,*!()';
  let value = '';
  for (let i = 0; i < length; i += 1) value += alphabet[Math.floor(random() * alphabet.length)];
  return value;
};

// 1. Installation-source grammar: randomized hostile strings must never expand
//    the allowlist beyond registry names, explicit git transports, or HTTPS archives.
const seeds = [
  'pkg@1.2.3', '@scope/pkg@2.0.0-rc.1', 'npm:@scope/pkg@2.0.0', 'alias@npm:@scope/pkg@2.0.0',
  'git+https://github.com/acme/pkg.git#main', 'git@github.com:acme/pkg.git',
  'https://github.com/acme/pkg/releases/download/v1/pkg.tgz',
  'file:C:/Windows/win.ini', 'pkg@file:C:/Windows/win.ini', 'link:/tmp/pkg', 'http://example.test/pkg.tgz',
  'git+http://evil.test/pkg.git', 'https://user:secret@github.com/acme/pkg.tgz',
  'git+https://user:secret@github.com/acme/pkg.git', 'pkg@../../outside', 'pkg@1.0.0\nother',
];
const prefixes = ['', '@scope/', 'npm:', 'alias@npm:', 'git+https://', 'git+ssh://', 'git@', 'https://', 'http://', 'file:', 'link:', 'pkg@'];
let accepted = 0;
const checkAccepted = (spec) => {
  if (!internals.installableSpec(spec)) return;
  accepted += 1;
  const normalized = spec.trim();
  assert.ok(normalized.length > 0 && normalized.length <= 2048);
  assert.equal(/\s/.test(normalized), false, 'accepted internal whitespace');
  assert.equal(/^(file|link):/i.test(normalized), false, 'accepted local file protocol');
  assert.equal(/^[\\/~]/.test(normalized), false, 'accepted rooted path');
  if (/\/\/[^/?#\s]*@/.test(normalized)) {
    // The literal SSH username `git@` is part of the address, not a credential.
    assert.match(normalized, /^git\+ssh:\/\/git@/i, 'accepted embedded credential');
  }
  assert.equal(safeSpec(normalized), normalized, 'accepted a credential-bearing URL');
  const packageBody = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(?:@[0-9A-Za-z*^~<>=|.+_-]+)?$/i;
  const registryShape =
    packageBody.test(normalized) ||
    (normalized.startsWith('npm:') && packageBody.test(normalized.slice(4))) ||
    (normalized.includes('@npm:') && packageBody.test(normalized.split('@npm:')[0]) && packageBody.test(normalized.split('@npm:')[1]));
  assert.ok(
    registryShape || /^(?:git\+(?:https|ssh):\/\/|git@|https:\/\/)/i.test(normalized),
    `accepted outside grammar: ${JSON.stringify(spec)}`,
  );
};
for (const base of seeds) {
  for (let i = 0; i < 160; i += 1) {
    const index = Math.floor(random() * (base.length + 1));
    const mutated = base.slice(0, index) + randomText(Math.floor(random() * 5)) + base.slice(index);
    checkAccepted(mutated);
  }
}
for (let i = 0; i < 8000; i += 1) checkAccepted(pick(prefixes) + randomText(Math.floor(random() * 42)));
for (const good of [
  'pkg@1.2.3',
  '@scope/pkg@2.0.0-rc.1',
  'alias@npm:@scope/pkg@1.0.0',
  'git+https://github.com/acme/pkg.git#main',
  'git+ssh://git@github.com/acme/pkg.git',
]) {
  assert.equal(internals.installableSpec(good), true);
  assert.ok(internals.portableInstallSpec('pkg', null, good), `portable form lost: ${good}`);
}
for (let i = 0; i < 8000; i += 1) {
  const bad = pick(['file:', 'link:', 'pkg@file:', 'pkg@link:']) + randomText(Math.floor(random() * 90));
  assert.equal(internals.installableSpec(bad), false, `accepted local source: ${JSON.stringify(bad)}`);
  assert.equal(safeSpec(bad).startsWith('file:') || safeSpec(bad).startsWith('link:'), Boolean(bad.startsWith('file:')) || Boolean(bad.startsWith('link:')));
}

// 2. URL trust boundary: users and paths on GitHub are fine; lookalike hosts,
//    downgraded schemes, and embedded-destination tricks are not.
for (const [url, expected] of [
  ['https://github.com/acme/pkg/releases/download/v1/pkg.tgz', true],
  ['https://objects.githubusercontent.com/asset', true],
  ['https://release-assets.githubusercontent.com/asset', true],
  ['http://github.com/acme/pkg.tgz', false],
  ['https://github.com.evil.test/acme/pkg.tgz', false],
  ['https://evilgithub.com/acme/pkg.tgz', false],
  ['https://githubusercontent.com/asset', false],
  ['https://github.com@evil.test/acme/pkg.tgz', false],
  ['https://user:secret@github.com/acme/pkg.tgz', true],
  ['file://github.com/acme/pkg.tgz', false],
  ['https://github.com./acme/pkg.tgz', false],
  ['https://GITHUB.COM/acme/pkg.tgz', true],
  ['not a url', false],
]) {
  assert.equal(internals.trustedReleaseUrl(url), expected, url);
}
const hosts = ['github.com', 'GITHUB.COM', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'github.com.evil.test', 'evilgithub.com', 'githubusercontent.com', 'evil.test', '127.0.0.1', '[::1]'];
for (let i = 0; i < 3000; i += 1) {
  const scheme = pick(['https', 'http', 'file', 'ftp', 'HTTPS']);
  const host = pick(hosts);
  const userinfo = pick(['', 'user:pass@', 'github.com@', '@']);
  const url = `${scheme}://${userinfo}${host}/acme/pkg.tgz?token=SECRET_CANARY#x`;
  const trusted = internals.trustedReleaseUrl(url);
  if (trusted) {
    const parsed = new URL(url);
    assert.equal(parsed.protocol, 'https:');
    assert.ok(parsed.hostname.toLowerCase() === 'github.com' || parsed.hostname.endsWith('.githubusercontent.com'));
  }
  assert.equal(url.includes('SECRET_CANARY') && safeSpec(url).includes('SECRET_CANARY'), false);
}

// 3. Three-hop valid redirect succeeds; a sixth redirect fails closed.
let hops = 0;
const ok = await internals.fetchTrustedRelease('https://github.com/a/release.tgz', async () => {
  hops += 1;
  return hops < 3
    ? new Response(null, { status: 302, headers: { location: `https://objects.githubusercontent.com/${hops}` } })
    : new Response('payload', { status: 200 });
});
assert.equal(await ok.text(), 'payload');
assert.equal(hops, 3);
hops = 0;
await assert.rejects(
  internals.fetchTrustedRelease('https://github.com/a/release.tgz', async () => {
    hops += 1;
    return new Response(null, { status: 302, headers: { location: `https://github.com/hop/${hops}` } });
  }),
  /too many times/,
);
assert.equal(hops, 6);

// 4. Credential fields in query strings and fragments, including camelCase and
//    percent-encoded names, never appear in stored specs or portable exports.
const credentialKeys = [
  'token', 'access_token', 'refresh_token', 'private-token', 'auth', 'authorization',
  'password', 'passwd', 'pwd', 'secret', 'client_secret', 'apiKey', 'api_key', 'apikey',
  'sig', 'signature', 'X-Amz-Signature', 'X-Amz-Credential', 'X-Amz-Security-Token',
  'x-goog-signature', 'jwt', 'code', 'ticket', 'access%5Ftoken', 'X%2DAmz%2DSignature',
];
for (const key of credentialKeys) {
  for (const prefix of ['?', '&', '#']) {
    const url = prefix === '?'
      ? `https://github.com/acme/pkg.tgz?${key}=SECRET_CANARY&color=blue`
      : `https://github.com/acme/pkg.tgz?download=1${prefix}${key}=SECRET_CANARY&color=blue`;
    const clean = safeSpec(url);
    assert.equal(clean.includes('SECRET_CANARY'), false, `${prefix}${key} leaked: ${clean}`);
  }
}
assert.equal(safeSpec('git+https://github.com/acme/pkg.git?download=1#token=x&ref=main'), 'git+https://github.com/acme/pkg.git?download=1#ref=main');
assert.equal(safeSpec('https://github.com/acme/pkg.tgz?color=blue&download=1'), 'https://github.com/acme/pkg.tgz?color=blue&download=1');
// An @ inside a query value must not be mistaken for URL userinfo.
assert.equal(
  safeSpec('https://github.com?email=a@b.com&token=SECRET_CANARY'),
  'https://github.com?email=a@b.com',
);
assert.equal(
  safeSpec('https://user:pass@github.com'),
  'https://github.com',
);
assert.equal(
  safeSpec('git+ssh://git@github.com/acme/pkg.git'),
  'git+ssh://git@github.com/acme/pkg.git',
);
assert.equal(
  safeSpec('https://github.com/acme/pkg.tgz?xcode=abc&barcode=123&postcode=200000&monkey=yes&token=SECRET_CANARY'),
  'https://github.com/acme/pkg.tgz?xcode=abc&barcode=123&postcode=200000&monkey=yes',
);

// 5. Checkpoint fuzz: random binary/nested trees round-trip byte-for-byte;
//    one altered byte in any backup or installed file is caught before restore.
const profile = mkdtempSync(join(tmpdir(), 'dshu-stress-'));
try {
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: {} }));
  writeFileSync(join(profile, 'cordis.patch.yml'), 'fuzz: true\n');
  for (let round = 0; round < 16; round += 1) {
    const name = `@fuzz/pkg-${round}`;
    const pkg = join(profile, 'node_modules', '@fuzz', `pkg-${round}`);
    const files = new Map();
    mkdirSync(join(pkg, 'dist', 'nested'), { recursive: true });
    const packageJson = Buffer.from(JSON.stringify({ name, version: '1.0.0' }));
    writeFileSync(join(pkg, 'package.json'), packageJson);
    files.set('package.json', packageJson);
    const count = 4 + Math.floor(random() * 18);
    for (let i = 0; i < count; i += 1) {
      const rel = i % 3 === 0 ? `dist/nested/f${i}.bin` : `dist/f${i}.js`;
      const bytes = Buffer.alloc(1 + Math.floor(random() * 1024));
      for (let j = 0; j < bytes.length; j += 1) bytes[j] = Math.floor(random() * 256);
      mkdirSync(dirname(join(pkg, rel)), { recursive: true });
      writeFileSync(join(pkg, rel), bytes);
      files.set(rel, bytes);
    }
    const checkpoint = await createCheckpoint({
      profileDir: profile,
      name,
      expectedFrom: '1.0.0',
      to: '2.0.0',
      action: 'update',
      kind: 'registry',
      sourceSpec: 'https://github.com/acme/pkg.tgz?token=SECRET_CANARY&download=1#access_token=SECRET_CANARY',
    });
    assert.equal(checkpoint.sourceSpec.includes('SECRET_CANARY'), false);
    await verifyCheckpoint(profile, checkpoint.id);
    assert.equal(await installedMatchesCheckpoint(profile, name, checkpoint.id), true);

    const selected = pick([...files.keys()]);
    const backupFile = join(profile, 'dsh-updater-checkpoints', checkpoint.id, 'package', selected);
    const backupBytes = readFileSync(backupFile);
    const damaged = Buffer.from(backupBytes);
    if (damaged.length === 0) throw new Error('unexpected empty file');
    damaged[Math.floor(random() * damaged.length)] ^= 0xff;
    writeFileSync(backupFile, damaged);
    await assert.rejects(() => verifyCheckpoint(profile, checkpoint.id), /校验失败|清单|不一致|损坏/);
    await assert.rejects(() => restoreCheckpointFiles(profile, checkpoint.id));
    writeFileSync(backupFile, backupBytes);
    await verifyCheckpoint(profile, checkpoint.id);

    const installedFile = join(pkg, selected);
    const installedBytes = readFileSync(installedFile);
    const changed = Buffer.from(installedBytes);
    changed[Math.floor(random() * changed.length)] ^= 0x5a;
    writeFileSync(installedFile, changed);
    assert.equal(await installedMatchesCheckpoint(profile, name, checkpoint.id), false);
    const restored = await restoreCheckpointFiles(profile, checkpoint.id);
    assert.equal(restored.version, '1.0.0');
    for (const [rel, expected] of files) assert.deepEqual(readFileSync(join(pkg, rel)), expected, `${name}: ${rel}`);
    assert.equal(await installedMatchesCheckpoint(profile, name, checkpoint.id), true);
    await deleteCheckpoint(profile, checkpoint.id);
  }
  assert.ok(accepted > 20, 'fuzz corpus should exercise accepted syntax too');
  console.log(`PASS stress: ${accepted} accepted specs from mutated/random corpus, 3000 URL trust cases, redirect limits, ${credentialKeys.length * 3} credential fields, 16 randomized checkpoint tamper/round-trip trees`);
} finally {
  rmSync(profile, { recursive: true, force: true });
}
