/**
 * Local, self-contained restore points for package mutations.
 *
 * A checkpoint is intentionally more than an audit record: it keeps a verified
 * copy of the installed package plus the profile declaration files that the
 * package manager changes during an install. It does not copy user documents,
 * sessions, credentials or arbitrary plugin-owned data; callers must describe
 * that boundary accurately in the UI and documentation.
 */

import { createHash, randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, readFile, readdir, readlink, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const CHECKPOINT_SCHEMA = 1;
export const CHECKPOINT_DIRNAME = 'dsh-updater-checkpoints';
export const CHECKPOINT_MAX_COUNT = 8;
export const CHECKPOINT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
export const CHECKPOINT_MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
export const CHECKPOINT_MAX_FILES = 30_000;

/** Profile declarations written by package operations. Never include credentials or sessions. */
export const PROFILE_DECLARATIONS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'cordis.yml',
  'cordis.patch.yml',
];

function rootOf(profileDir) {
  if (typeof profileDir !== 'string' || !profileDir) throw new Error('profile directory is unavailable');
  return join(profileDir, CHECKPOINT_DIRNAME);
}

function validId(id) {
  return typeof id === 'string' && /^[a-z0-9-]{6,64}$/i.test(id);
}

function validName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)
  );
}

/** The lexical package directory for a valid npm package name. */
export function installedPackagePath(profileDir, name) {
  if (!validName(name)) throw new Error('invalid package name');
  return join(profileDir, 'node_modules', ...name.split('/'));
}

/** Read the version actually present on disk; null when the package is absent or unreadable. */
export async function installedVersionOnDisk(profileDir, name) {
  try {
    const manifest = JSON.parse(await readFile(join(installedPackagePath(profileDir, name), 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function safeSpec(value) {
  // source specs are kept for recovery only; never persist a URL password/token.
  return String(value ?? '')
    .replace(/(\/\/)[^/@\s]+@/g, '$1')
    .slice(0, 1000);
}

function newId(now) {
  return `${now.toString(36)}-${randomBytes(4).toString('hex')}`;
}

async function measureTree(source) {
  let files = 0;
  let bytes = 0;
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const info = await lstat(full);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        files += 1;
        bytes += info.size;
        if (files > CHECKPOINT_MAX_FILES) throw new Error(`恢复点文件数超过上限（${CHECKPOINT_MAX_FILES}）`);
        if (bytes > CHECKPOINT_MAX_PACKAGE_BYTES) throw new Error('插件文件过大，超过单个恢复点上限（256 MiB）');
      }
    }
  }
  await walk(source);
  return { files, bytes };
}

/** Digest the copied tree itself, so later verification detects a missing/tampered file. */
async function digestTree(root) {
  const digest = createHash('sha256');
  let files = 0;
  let bytes = 0;
  async function walk(dir, relative = '') {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      const info = await lstat(full);
      if (entry.isSymbolicLink()) {
        files += 1;
        const target = await readlink(full);
        digest.update(`l\0${rel}\0${target}\0`);
      } else if (entry.isDirectory()) {
        digest.update(`d\0${rel}\0`);
        await walk(full, rel);
      } else if (entry.isFile()) {
        const data = await readFile(full);
        files += 1;
        bytes += data.length;
        digest.update(`f\0${rel}\0${data.length}\0`);
        digest.update(data);
      }
    }
  }
  await walk(root);
  return { files, bytes, sha256: digest.digest('hex') };
}

async function writeMeta(dir, meta) {
  const temporary = join(dir, `.checkpoint-${process.pid}-${Date.now()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  await rename(temporary, join(dir, 'checkpoint.json'));
}

function normalizeMeta(raw, dirName) {
  if (!raw || raw.schema !== CHECKPOINT_SCHEMA || !validId(raw.id) || raw.id !== dirName) return null;
  if (!validName(raw.name) || typeof raw.from !== 'string' || typeof raw.createdAt !== 'number') return null;
  if (!raw.package || typeof raw.package.sha256 !== 'string' || typeof raw.package.files !== 'number') return null;
  if (!raw.configHashes || typeof raw.configHashes !== 'object') return null;
  return {
    schema: CHECKPOINT_SCHEMA,
    id: raw.id,
    createdAt: raw.createdAt,
    name: raw.name,
    from: raw.from,
    to: typeof raw.to === 'string' ? raw.to : null,
    action: ['update', 'rollback', 'restore', 'safety'].includes(raw.action) ? raw.action : 'update',
    kind: ['registry', 'alias', 'release'].includes(raw.kind) ? raw.kind : 'registry',
    sourceSpec: safeSpec(raw.sourceSpec),
    status: ['ready', 'needs-recovery', 'restored'].includes(raw.status) ? raw.status : 'ready',
    package: {
      files: raw.package.files,
      bytes: raw.package.bytes,
      sha256: raw.package.sha256,
      manifestSha256: typeof raw.package.manifestSha256 === 'string' ? raw.package.manifestSha256 : null,
    },
    configHashes: Object.fromEntries(
      Object.entries(raw.configHashes)
        .filter(([name, hash]) => PROFILE_DECLARATIONS.includes(name) && typeof hash === 'string')
        .map(([name, hash]) => [name, hash]),
    ),
    restoredAt: typeof raw.restoredAt === 'number' ? raw.restoredAt : null,
  };
}

async function readMetaByDir(root, id) {
  if (!validId(id)) throw new Error('invalid checkpoint id');
  const dir = join(root, id);
  let raw;
  try {
    raw = JSON.parse(await readFile(join(dir, 'checkpoint.json'), 'utf8'));
  } catch {
    throw new Error('恢复点不存在或元数据已损坏');
  }
  const meta = normalizeMeta(raw, id);
  if (!meta) throw new Error('恢复点元数据格式无效');
  return { dir, meta };
}

export function checkpointSummary(meta) {
  return {
    id: meta.id,
    createdAt: meta.createdAt,
    name: meta.name,
    from: meta.from,
    to: meta.to,
    action: meta.action,
    kind: meta.kind,
    status: meta.status,
    files: meta.package.files,
    bytes: meta.package.bytes,
    declarations: Object.keys(meta.configHashes),
    restoredAt: meta.restoredAt,
  };
}

/** All readable checkpoints, newest first. Corrupt/unrelated folders are ignored. */
export async function listCheckpoints(profileDir, options = {}) {
  const root = rootOf(profileDir);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !validId(entry.name)) continue;
    try {
      const { meta } = await readMetaByDir(root, entry.name);
      if (!options.name || meta.name === options.name) out.push(meta);
    } catch {
      // An unreadable old folder must not make the whole recovery listing unusable.
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getCheckpoint(profileDir, id) {
  return (await readMetaByDir(rootOf(profileDir), id)).meta;
}

export async function setCheckpointStatus(profileDir, id, status, extra = {}) {
  if (!['ready', 'needs-recovery', 'restored'].includes(status)) throw new Error('invalid checkpoint status');
  const root = rootOf(profileDir);
  const { dir, meta } = await readMetaByDir(root, id);
  const next = { ...meta, ...extra, status };
  await writeMeta(dir, next);
  return next;
}

export async function deleteCheckpoint(profileDir, id) {
  const root = rootOf(profileDir);
  const { dir, meta } = await readMetaByDir(root, id);
  if (meta.status === 'needs-recovery') throw new Error('此恢复点标记为需要恢复，完成恢复或明确修复前不会删除');
  await rm(dir, { recursive: true, force: false });
  return true;
}

async function prune(root, incomingBytes) {
  const entries = [];
  const dirents = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of dirents) {
    try {
      const { meta } = await readMetaByDir(root, entry.name);
      entries.push(meta);
    } catch {
      // ignore partial/corrupt leftover; never use it for pruning decisions
    }
  }
  entries.sort((a, b) => a.createdAt - b.createdAt);
  let total = entries.reduce((sum, item) => sum + (item.package.bytes || 0), 0);
  let count = entries.length;
  for (const item of entries) {
    if (count < CHECKPOINT_MAX_COUNT && total + incomingBytes <= CHECKPOINT_MAX_TOTAL_BYTES) break;
    if (item.status === 'needs-recovery') continue;
    await rm(join(root, item.id), { recursive: true, force: true });
    total -= item.package.bytes || 0;
    count -= 1;
  }
  if (count >= CHECKPOINT_MAX_COUNT || total + incomingBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
    throw new Error('恢复点存储空间不足；请先还原或清理旧的恢复点');
  }
}

/**
 * Snapshot the exact installed files BEFORE a mutation. Throws on any snapshot
 * failure, allowing the caller to refuse a mutation when no recovery exists.
 */
export async function createCheckpoint({
  profileDir,
  name,
  expectedFrom = null,
  to = null,
  action = 'update',
  kind = 'registry',
  sourceSpec = '',
}) {
  if (!validName(name)) throw new Error('无法为这个包名创建恢复点');
  const root = rootOf(profileDir);
  const source = installedPackagePath(profileDir, name);
  const manifestBytes = await readFile(join(source, 'package.json'));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (expectedFrom && manifest.version !== expectedFrom) {
    throw new Error(`已安装版本 ${manifest.version ?? '未知'} 与待保护版本 ${expectedFrom} 不一致，已拒绝修改`);
  }
  if (typeof manifest.version !== 'string') throw new Error('已安装插件缺少有效版本号');
  const measured = await measureTree(source);
  await mkdir(root, { recursive: true });
  await prune(root, measured.bytes);
  const now = Date.now();
  const id = newId(now);
  const staging = join(root, `.partial-${id}`);
  try {
    await mkdir(join(staging, 'config'), { recursive: true });
    await cp(source, join(staging, 'package'), {
      recursive: true,
      force: false,
      errorOnExist: true,
      dereference: false,
      preserveTimestamps: true,
    });
    const digest = await digestTree(join(staging, 'package'));
    if (digest.files !== measured.files || digest.bytes !== measured.bytes) {
      throw new Error('恢复点复制后的文件清单不一致，已取消');
    }
    const configHashes = {};
    for (const file of PROFILE_DECLARATIONS) {
      let bytes;
      try {
        bytes = await readFile(join(profileDir, file));
      } catch {
        continue;
      }
      await writeFile(join(staging, 'config', file), bytes);
      configHashes[file] = sha256(bytes);
    }
    const meta = {
      schema: CHECKPOINT_SCHEMA,
      id,
      createdAt: now,
      name,
      from: manifest.version,
      to: typeof to === 'string' ? to : null,
      action,
      kind,
      sourceSpec: safeSpec(sourceSpec),
      status: 'ready',
      package: { ...digest, manifestSha256: sha256(manifestBytes) },
      configHashes,
      restoredAt: null,
    };
    await writeFile(join(staging, 'checkpoint.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    await rename(staging, join(root, id));
    return meta;
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** Verify the copied package and declaration files against the recorded digests. */
export async function verifyCheckpoint(profileDir, id) {
  const root = rootOf(profileDir);
  const { dir, meta } = await readMetaByDir(root, id);
  const actual = await digestTree(join(dir, 'package'));
  if (actual.files !== meta.package.files || actual.bytes !== meta.package.bytes || actual.sha256 !== meta.package.sha256) {
    throw new Error('恢复点文件校验失败：备份已缺失或被修改');
  }
  for (const [file, expected] of Object.entries(meta.configHashes)) {
    let bytes;
    try {
      bytes = await readFile(join(dir, 'config', file));
    } catch {
      throw new Error(`恢复点缺少配置声明 ${file}`);
    }
    if (sha256(bytes) !== expected) throw new Error(`恢复点配置声明 ${file} 校验失败`);
  }
  return meta;
}

/**
 * Check that the installed package currently equals this snapshot. A matching
 * version string alone is not enough: a failed install can leave a half-written
 * package with the old manifest.
 */
export async function installedMatchesCheckpoint(profileDir, name, id) {
  const { meta } = await readMetaByDir(rootOf(profileDir), id);
  if (meta.name !== name) return false;
  try {
    const actual = await digestTree(installedPackagePath(profileDir, name));
    return actual.files === meta.package.files && actual.bytes === meta.package.bytes && actual.sha256 === meta.package.sha256;
  } catch {
    return false;
  }
}

/**
 * Last-resort physical restore. Keeps the replaced directory only until the
 * new copy has been moved into place, so a failed copy can be rolled back.
 * Callers must verify and then reload/restart the Host runtime as appropriate.
 */
export async function restoreCheckpointFiles(profileDir, id, options = {}) {
  const meta = await verifyCheckpoint(profileDir, id);
  const root = rootOf(profileDir);
  const dir = join(root, id);
  const destination = installedPackagePath(profileDir, meta.name);
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const staged = `${destination}.dsh-updater-restore-${id}`;
  const replaced = join(dir, 'replaced-by-restore');
  await rm(staged, { recursive: true, force: true }).catch(() => {});
  await rm(replaced, { recursive: true, force: true }).catch(() => {});
  await cp(join(dir, 'package'), staged, { recursive: true, force: false, errorOnExist: true, preserveTimestamps: true });
  let movedOld = false;
  try {
    try {
      await rename(destination, replaced);
      movedOld = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    await rename(staged, destination);
    const installed = await digestTree(destination);
    if (
      installed.files !== meta.package.files ||
      installed.bytes !== meta.package.bytes ||
      installed.sha256 !== meta.package.sha256
    ) {
      throw new Error('还原后的安装文件与恢复点摘要不一致');
    }
    if (movedOld) await rm(replaced, { recursive: true, force: true }).catch(() => {});
  } catch (error) {
    await rm(staged, { recursive: true, force: true }).catch(() => {});
    if (movedOld) {
      await rm(destination, { recursive: true, force: true }).catch(() => {});
      await rename(replaced, destination).catch(() => {});
    }
    throw error;
  }
  const restoredConfigs = [];
  try {
    if (options.declarations !== false) {
      for (const file of Object.keys(meta.configHashes)) {
        const bytes = await readFile(join(dir, 'config', file));
        if (sha256(bytes) !== meta.configHashes[file]) throw new Error(`恢复点配置声明 ${file} 校验失败`);
        const temporary = join(profileDir, `.${file}.dsh-updater-restore-${id}`);
        await writeFile(temporary, bytes);
        await rename(temporary, join(profileDir, file));
        restoredConfigs.push(file);
      }
    }
  } catch (error) {
    await setCheckpointStatus(profileDir, id, 'needs-recovery').catch(() => {});
    throw new Error(`插件文件已还原，但配置声明恢复失败，需要检查并重启：${error?.message || error}`);
  }
  await setCheckpointStatus(profileDir, id, 'restored', { restoredAt: Date.now() });
  return {
    ok: true,
    id,
    name: meta.name,
    version: meta.from,
    files: meta.package.files,
    bytes: meta.package.bytes,
    declarations: restoredConfigs,
    restartRequired: true,
  };
}
