/** Self-contained restore points for package mutations (package + profile declarations only). */

import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import fsp, { cp, lstat, mkdir, readFile, readdir, readlink, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

export const CHECKPOINT_SCHEMA = 1;
export const CHECKPOINT_DIRNAME = 'dsh-updater-checkpoints';
export const CHECKPOINT_MAX_COUNT = 8;
export const CHECKPOINT_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
export const CHECKPOINT_MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
export const CHECKPOINT_MAX_FILES = 30_000;
const CHECKPOINT_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

/** Profile declarations written by package operations. Never include credentials or sessions. */
export const PROFILE_DECLARATIONS = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.yml', 'cordis.patch.yml'];
const RESTORE_JOURNAL = 'restore-journal.json';
const RESTORE_BACKUP_DIR = 'restore-backup';
const RESTORE_SCHEMA = 1;
const RESTORE_PHASES = new Set(['preparing', 'prepared', 'replacing-package', 'replacing-declarations', 'verifying', 'rolling-back', 'partial', 'manual', 'rollback-failed', 'unrecorded']);
const DEP_SECTIONS = ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies'];
function rootOf(profileDir) {
  if (typeof profileDir !== 'string' || !profileDir) throw new Error('profile directory is unavailable');
  return join(profileDir, CHECKPOINT_DIRNAME);
}
function validId(id) {
  return typeof id === 'string' && /^[a-z0-9-]{6,64}$/i.test(id);
}
function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name);
}
/** The lexical package directory for a valid npm package name. */
export function installedPackagePath(profileDir, name) {
  if (!validName(name)) throw new Error('invalid package name');
  return join(profileDir, 'node_modules', ...name.split('/'));
}
export async function installedVersionOnDisk(profileDir, name) {
  try {
    const manifest = JSON.parse(await readFile(join(installedPackagePath(profileDir, name), 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch { return null; }
}
function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** Atomic writer: keeps the last valid copy as `.bak`, quarantines a corrupt primary, removes temp files. */
function writeTextAtomic(file, text, options = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temporary, text);
  try {
    if (existsSync(file)) {
      let previous = null;
      let valid = false;
      try { previous = readFileSync(file, 'utf8'); valid = typeof options.validate === 'function' ? Boolean(options.validate(previous)) : true; } catch { valid = false; }
      if (valid && options.skipBackup !== true) {
        const backup = `${file}.bak.${randomBytes(4).toString('hex')}.tmp`;
        writeFileSync(backup, previous);
        renameSync(backup, `${file}.bak`);
      } else if (!valid && options.quarantineCorrupt !== false) {
        try { copyFileSync(file, `${file}.corrupt-${Date.now()}-${randomBytes(4).toString('hex')}`); } catch { /* best effort */ }
      }
    }
    renameSync(temporary, file);
  } catch (error) { try { unlinkSync(temporary); } catch { /* already gone */ } throw error; }
}

export function safeSpec(value) {
  let text = String(value ?? '');
  const authority = /^([a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)([\s\S]*)$/i.exec(text);
  if (authority) {
    const at = authority[2].lastIndexOf('@');
    const scheme = (authority[1] || '').toLowerCase();
    if (at >= 0) {
      const user = authority[2].slice(0, at);
      const keepGitUser = (scheme === 'git+ssh:' || scheme === 'ssh:') && user === 'git';
      if (!keepGitUser) text = `${authority[1] || ''}//${authority[2].slice(at + 1)}${authority[3]}`;
    }
  }
  const credential = /(?:^|[_-])(?:token|auth|authorization|secret|password|passwd|pwd|api[_-]?key|private[_-]?key|key|signature|sig|credential|jwt|ticket|otp)$/i;
  const sensitiveKey = (raw) => {
    let key = raw;
    try { key = decodeURIComponent(raw); } catch { /* raw key */ }
    const normalized = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    if (credential.test(normalized)) return true;
    if (normalized === 'code' || normalized === 'state') return true;
    return /(?:^|_)(?:auth|authorization|access|verification|verify|security)[_-]?code$/.test(normalized);
  };
  text = text
    .replace(/([?&#])([^=&#?\s]+)=([^&#?\s]*)/g, (whole, separator, rawKey) => (sensitiveKey(rawKey) ? separator : whole))
    .replace(/\?&+/g, '?').replace(/#&+/g, '#').replace(/&&+/g, '&').replace(/[?&]#/g, '#').replace(/[?&#]$/g, '');
  return text.slice(0, 2048);
}
function newId(now) { return `${now.toString(36)}-${randomBytes(4).toString('hex')}`; }

async function measureTree(source) {
  let files = 0;
  let bytes = 0;
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isSymbolicLink()) {
        files += 1;
        if (files > CHECKPOINT_MAX_FILES) throw new Error(`恢复点文件数超过上限（${CHECKPOINT_MAX_FILES}）`);
      } else if (entry.isFile()) {
        const info = await lstat(full);
        files += 1;
        bytes += info.size;
        if (files > CHECKPOINT_MAX_FILES) throw new Error(`恢复点文件数超过上限（${CHECKPOINT_MAX_FILES}）`);
        if (bytes > CHECKPOINT_MAX_PACKAGE_BYTES) throw new Error('插件文件过大，超过单个恢复点上限（256 MiB）');
      } else {
        throw new Error(`安装目录包含不支持的特殊文件：${full}`);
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
  let rootInfo;
  try {
    rootInfo = await lstat(root);
  } catch {
    throw new Error('待校验的插件目录不存在或无法读取');
  }
  if (rootInfo.isSymbolicLink()) {
    throw new Error('插件目录是符号链接，无法作为自包含恢复点校验；请改用真实目录安装');
  }
  async function walk(dir, relative = '') {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      const info = await lstat(full);
      if (entry.isSymbolicLink()) {
        files += 1;
        if (files > CHECKPOINT_MAX_FILES) throw new Error(`恢复点文件数超过上限（${CHECKPOINT_MAX_FILES}）`);
        const target = await readlink(full);
        digest.update(`l\0${rel}\0${target}\0`);
      } else if (entry.isDirectory()) {
        digest.update(`d\0${rel}\0`);
        await walk(full, rel);
      } else if (entry.isFile()) {
        if (files + 1 > CHECKPOINT_MAX_FILES) throw new Error(`恢复点文件数超过上限（${CHECKPOINT_MAX_FILES}）`);
        if (bytes + info.size > CHECKPOINT_MAX_PACKAGE_BYTES) throw new Error('插件文件过大，超过单个恢复点上限（256 MiB）');
        const data = await readFile(full);
        files += 1;
        bytes += data.length;
        digest.update(`f\0${rel}\0${data.length}\0`);
        digest.update(data);
      } else {
        throw new Error(`插件目录包含不支持的特殊文件：${full}`);
      }
    }
  }
  await walk(root);
  return { files, bytes, sha256: digest.digest('hex') };
}

function normalizeRestoreInfo(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!['restored', 'partial', 'interrupted', 'needs-manual', 'unrecorded', 'already-restored'].includes(raw.state)) return null;
  const info = { state: raw.state };
  if (typeof raw.phase === 'string' && raw.phase.length <= 64) info.phase = raw.phase;
  if (Number.isFinite(raw.at)) info.at = raw.at;
  if (typeof raw.message === 'string' && raw.message) info.message = raw.message.slice(0, 500);
  if (Array.isArray(raw.skipped)) { const skipped = raw.skipped.filter((item) => typeof item === 'string').slice(0, 16); if (skipped.length) info.skipped = skipped; }
  return info;
}

function normalizeMeta(raw, dirName) {
  if (!raw || raw.schema !== CHECKPOINT_SCHEMA || !validId(raw.id) || raw.id !== dirName) return null;
  if (!validName(raw.name) || typeof raw.from !== 'string' || !raw.from || raw.from.length > 128) return null;
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,127}$/.test(raw.from)) return null;
  if (!Number.isFinite(raw.createdAt) || raw.createdAt <= 0) return null;
  if (!raw.package || typeof raw.package.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.package.sha256) ||
    !Number.isSafeInteger(raw.package.files) || raw.package.files < 0 ||
    !Number.isSafeInteger(raw.package.bytes) || raw.package.bytes < 0) return null;
  if (!raw.configHashes || typeof raw.configHashes !== 'object' || Array.isArray(raw.configHashes)) return null;
  const configHashes = Object.fromEntries(
    Object.entries(raw.configHashes).filter(([name, hash]) => PROFILE_DECLARATIONS.includes(name) && typeof hash === 'string'),
  );
  let absentDeclarations;
  if (raw.absentDeclarations !== undefined) {
    if (!Array.isArray(raw.absentDeclarations) || raw.absentDeclarations.some((name) => typeof name !== 'string')) return null;
    absentDeclarations = [...new Set(raw.absentDeclarations.filter((name) => PROFILE_DECLARATIONS.includes(name)))];
    if (absentDeclarations.some((name) => Object.prototype.hasOwnProperty.call(configHashes, name))) return null;
  }
  const restore = normalizeRestoreInfo(raw.restore);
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
    package: { files: raw.package.files, bytes: raw.package.bytes, sha256: raw.package.sha256,
      manifestSha256: typeof raw.package.manifestSha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.package.manifestSha256) ? raw.package.manifestSha256 : null },
    configHashes,
    ...(absentDeclarations ? { absentDeclarations } : {}),
    restoredAt: typeof raw.restoredAt === 'number' && Number.isFinite(raw.restoredAt) ? raw.restoredAt : null,
    ...(restore ? { restore } : {}),
  };
}

/** Verify every declaration is accounted for: hashed backup or intentional absence. */
async function assertDeclarationRecords(dir, meta) {
  let entries;
  try { entries = await readdir(join(dir, 'config'), { withFileTypes: true }); }
  catch (error) { if (error?.code !== 'ENOENT') throw error; entries = []; }
  const recorded = new Set(Object.keys(meta.configHashes));
  if (Array.isArray(meta.absentDeclarations)) {
    const unaccounted = PROFILE_DECLARATIONS.filter((file) => !recorded.has(file) && !meta.absentDeclarations.includes(file));
    if (unaccounted.length) throw new Error(`恢复点元数据缺少配置声明记录：${unaccounted.join(', ')}`);
  }
  for (const entry of entries) {
    if (!PROFILE_DECLARATIONS.includes(entry.name)) continue;
    if (!entry.isFile()) throw new Error(`恢复点配置声明 ${entry.name} 不是普通文件`);
    if (!recorded.has(entry.name)) throw new Error(`恢复点配置声明 ${entry.name} 没有记录在元数据中`);
  }
}
function metaCandidate(file, dirName) {
  return lstat(file)
    .then(async (info) => {
      if (!info.isFile()) return { reason: 'not-file', error: `${file} 不是普通文件` };
      let text;
      try { text = await readFile(file, 'utf8'); } catch (error) { return { reason: 'unreadable', error: error?.message || String(error) }; }
      let raw;
      try { raw = JSON.parse(text); } catch (error) { return { reason: 'corrupt', error: error?.message || String(error), text }; }
      const meta = normalizeMeta(raw, dirName);
      if (!meta) return { reason: 'invalid', error: '恢复点元数据格式无效', text };
      return { reason: 'ok', meta, text };
    })
    .catch((error) => ({ reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable', error: error?.message || String(error) }));
}
function writeMeta(dir, meta) {
  const normalized = normalizeMeta(meta, meta.id);
  if (!normalized) throw new Error('恢复点元数据格式无效');
  const text = `${JSON.stringify(normalized, null, 2)}\n`;
  writeTextAtomic(join(dir, 'checkpoint.json'), text, {
    validate: (previous) => {
      try { return normalizeMeta(JSON.parse(previous), meta.id) !== null; } catch { return false; }
    },
    quarantineCorrupt: true,
  });
}
function journalState(journal) {
  if (journal.phase === 'partial') return 'partial';
  if (journal.phase === 'manual' || journal.phase === 'rollback-failed') return 'needs-manual';
  if (journal.phase === 'unrecorded') return 'unrecorded';
  return 'interrupted';
}
function restoreInfoFromJournal(journal) {
  const info = { state: journalState(journal), phase: journal.phase, ...(Number.isFinite(journal.startedAt) ? { at: journal.startedAt } : {}) };
  if (typeof journal.error === 'string' && journal.error) info.message = journal.error.slice(0, 500);
  if (Array.isArray(journal.skipped) && journal.skipped.length) { const skipped = journal.skipped.filter((item) => typeof item === 'string').slice(0, 16); if (skipped.length) info.skipped = skipped; }
  return info;
}
async function readRestoreJournal(dir, id) {
  const file = join(dir, RESTORE_JOURNAL);
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return { schema: RESTORE_SCHEMA, id, phase: 'manual', error: `无法读取恢复日志：${error?.message || error}` };
  }
  if (!info.isFile()) return { schema: RESTORE_SCHEMA, id, phase: 'manual', error: '恢复日志不是普通文件' };
  let text;
  try { text = await readFile(file, 'utf8'); } catch (error) { return { schema: RESTORE_SCHEMA, id, phase: 'manual', error: `无法读取恢复日志：${error?.message || error}` }; }
  let raw;
  try { raw = JSON.parse(text); } catch (error) { return { schema: RESTORE_SCHEMA, id, phase: 'manual', error: `恢复日志损坏：${error?.message || error}` }; }
  if (!raw || raw.schema !== RESTORE_SCHEMA || raw.id !== id || typeof raw.phase !== 'string' || !RESTORE_PHASES.has(raw.phase)) return { schema: RESTORE_SCHEMA, id, phase: 'manual', error: '恢复日志格式无效' };
  return raw;
}

async function readMetaByDir(root, id) {
  if (!validId(id)) throw new Error('invalid checkpoint id');
  const dir = join(root, id);
  const primary = await metaCandidate(join(dir, 'checkpoint.json'), id);
  let meta = null;
  if (primary.reason === 'ok') meta = primary.meta;
  else {
    const fallbackable = ['missing', 'corrupt', 'invalid'].includes(primary.reason);
    if (!fallbackable) throw new Error('恢复点不存在或元数据已损坏');
    const backup = await metaCandidate(join(dir, 'checkpoint.json.bak'), id);
    if (backup.reason !== 'ok') throw new Error('恢复点不存在或元数据已损坏');
    meta = backup.meta;
    try {
      writeTextAtomic(join(dir, 'checkpoint.json'), backup.text, {
        validate: (previous) => {
          try { return normalizeMeta(JSON.parse(previous), id) !== null; } catch { return false; }
        },
        skipBackup: true,
        quarantineCorrupt: true,
      });
    } catch { /* repair is best-effort */ }
  }
  const journal = await readRestoreJournal(dir, id);
  if (journal) meta = { ...meta, status: 'needs-recovery', restore: restoreInfoFromJournal(journal) };
  return { dir, meta, journal };
}

export function checkpointSummary(meta) {
  return {
    id: meta.id, createdAt: meta.createdAt, name: meta.name, from: meta.from, to: meta.to,
    action: meta.action, kind: meta.kind, status: meta.status,
    files: meta.package.files, bytes: meta.package.bytes,
    declarations: Object.keys(meta.configHashes), restoredAt: meta.restoredAt,
    ...(meta.restore ? { restore: meta.restore } : {}),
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
    } catch { /* ignore unreadable old folder */ }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}
export async function getCheckpoint(profileDir, id) {
  return (await readMetaByDir(rootOf(profileDir), id)).meta;
}
export async function setCheckpointStatus(profileDir, id, status, extra = {}) {
  if (!['ready', 'needs-recovery', 'restored'].includes(status)) throw new Error('invalid checkpoint status');
  const root = rootOf(profileDir);
  const { dir, meta, journal } = await readMetaByDir(root, id);
  const base = { ...meta };
  if (journal) delete base.restore;
  const next = { ...base, ...extra, status };
  if (journal && !Object.prototype.hasOwnProperty.call(extra, 'restore')) delete next.restore;
  writeMeta(dir, next);
  return next;
}
export async function deleteCheckpoint(profileDir, id, options = {}) {
  const root = rootOf(profileDir);
  const { dir, meta } = await readMetaByDir(root, id);
  if (meta.status === 'needs-recovery' && options.force !== true) {
    throw new Error('此恢复点标记为需要恢复；确认放弃恢复点后才能强制丢弃');
  }
  await rm(dir, { recursive: true, force: false });
  return true;
}
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}
async function stagingIsLive(path) {
  try {
    const raw = JSON.parse(await readFile(join(path, 'owner.json'), 'utf8'));
    return processAlive(raw.pid);
  } catch {
    return false;
  }
}

async function prune(root, incomingBytes, protectedIds = new Set()) {
  const entries = [];
  const dirents = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of dirents) {
    if (/^\.partial-/.test(entry.name)) {
      const full = join(root, entry.name);
      if (await stagingIsLive(full)) continue;
      await rm(full, { recursive: true, force: true }).catch(() => {});
      continue;
    }
    try {
      const { meta } = await readMetaByDir(root, entry.name);
      entries.push(meta);
    } catch { /* ignore partial/corrupt leftover */ }
  }
  entries.sort((a, b) => a.createdAt - b.createdAt);
  let total = entries.reduce((sum, item) => sum + (item.package.bytes || 0), 0);
  let count = entries.length;
  for (const item of entries) {
    if (count <= CHECKPOINT_MAX_COUNT && total + incomingBytes <= CHECKPOINT_MAX_TOTAL_BYTES) break;
    if (item.status === 'needs-recovery' || protectedIds.has(item.id)) continue;
    await rm(join(root, item.id), { recursive: true, force: true });
    total -= item.package.bytes || 0;
    count -= 1;
  }
  if (count > CHECKPOINT_MAX_COUNT || total + incomingBytes > CHECKPOINT_MAX_TOTAL_BYTES) {
    throw new Error('恢复点存储空间不足；请先还原或清理旧的恢复点');
  }
}

async function copyLinkEntry(source, destination) {
  const target = await readlink(source);
  try {
    if (process.platform !== 'win32') { await fsp.symlink(target, destination); return; }
    let directory = false;
    try { directory = (await fsp.stat(source)).isDirectory(); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (directory && isAbsolute(target)) {
      try { await fsp.symlink(target, destination, 'junction'); return; } catch (error) { if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error; }
    }
    await fsp.symlink(target, destination, directory ? 'dir' : 'file');
  } catch (error) {
    const failure = new Error(`无法在恢复点中安全保留链接 ${source} -> ${target}（${error?.code || 'link error'}）：当前平台、文件系统或账户权限不允许创建该符号链接；请启用 Windows 开发者模式或以具备符号链接权限的账户重试，本次操作已取消且未跳过或解引用该链接`);
    failure.cause = error;
    failure.code = error?.code;
    failure.linkStorage = true;
    throw failure;
  }
}
async function copyPackageTree(source, destination) {
  await cp(source, destination, {
    recursive: true, force: false, errorOnExist: true, dereference: false, preserveTimestamps: true,
    filter: async (entry, target) => {
      if (!lstatSync(entry).isSymbolicLink()) return true;
      await copyLinkEntry(entry, target);
      return false;
    },
  });
}

/** Snapshot the exact installed files BEFORE a mutation; throws on failure. */
async function createCheckpointOnce({
  profileDir,
  name,
  expectedFrom = null,
  to = null,
  action = 'update',
  kind = 'registry',
  sourceSpec = '',
  protectIds = [],
}) {
  if (!validName(name)) throw new Error('无法为这个包名创建恢复点');
  const root = rootOf(profileDir);
  const source = installedPackagePath(profileDir, name);
  const sourceInfo = await lstat(source).catch(() => null);
  if (!sourceInfo) {
    const missing = new Error('已安装插件目录不存在或无法读取');
    missing.code = 'ENOENT';
    throw missing;
  }
  if (sourceInfo.isSymbolicLink()) {
    throw new Error('插件目录是符号链接，无法创建自包含恢复点；请改用真实目录安装');
  }
  const manifestPath = join(source, 'package.json');
  const manifestInfo = await lstat(manifestPath).catch(() => null);
  if (!manifestInfo || !manifestInfo.isFile() || manifestInfo.size > CHECKPOINT_MAX_MANIFEST_BYTES) {
    const missing = new Error('已安装插件的 package.json 缺失或异常过大');
    if (!manifestInfo) missing.code = 'ENOENT';
    throw missing;
  }
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (expectedFrom && manifest.version !== expectedFrom) {
    throw new Error(`已安装版本 ${manifest.version ?? '未知'} 与待保护版本 ${expectedFrom} 不一致，已拒绝修改`);
  }
  if (typeof manifest.version !== 'string') throw new Error('已安装插件缺少有效版本号');
  const measured = await measureTree(source);
  await mkdir(root, { recursive: true });
  const now = Date.now();
  const id = newId(now);
  const staging = join(root, `.partial-${id}`);
  try {
    await mkdir(join(staging, 'config'), { recursive: true });
    await writeFile(join(staging, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: now }), 'utf8');
    await copyPackageTree(source, join(staging, 'package'));
    const digest = await digestTree(join(staging, 'package'));
    if (digest.files !== measured.files || digest.bytes !== measured.bytes) {
      throw new Error('恢复点复制后的文件清单不一致，已取消');
    }
    const configHashes = {};
    const absentDeclarations = [];
    for (const file of PROFILE_DECLARATIONS) {
      let bytes;
      try { bytes = await readFile(join(profileDir, file)); } catch (error) {
        if (error?.code === 'ENOENT') { absentDeclarations.push(file); continue; }
        const failure = new Error(`无法读取配置声明 ${file}，已取消创建恢复点：${error?.message || error}`);
        if (error && typeof error === 'object') {
          failure.cause = error;
          if (error.code !== undefined) failure.code = error.code;
          if (Array.isArray(error.errors)) failure.errors = error.errors;
        }
        throw failure;
      }
      await writeFile(join(staging, 'config', file), bytes);
      configHashes[file] = sha256(bytes);
    }
    const meta = {
      schema: CHECKPOINT_SCHEMA, id, createdAt: now, name, from: manifest.version,
      to: typeof to === 'string' ? to : null, action, kind, sourceSpec: safeSpec(sourceSpec), status: 'ready',
      package: { ...digest, manifestSha256: sha256(manifestBytes) },
      configHashes, absentDeclarations, restoredAt: null,
    };
    await writeFile(join(staging, 'checkpoint.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    await rename(staging, join(root, id));
    await rm(join(root, id, 'owner.json'), { force: true }).catch(() => {});
    try { await prune(root, 0, new Set([id, ...protectIds])); }
    catch (pruneError) { await rm(join(root, id), { recursive: true, force: true }).catch(() => {}); throw pruneError; }
    return meta;
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** Retry a snapshot that raced with another installer instead of saving a partial copy. */
export async function createCheckpoint(options) {
  const retryable = new Set(['ENOENT', 'EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'UNKNOWN']);
  const transient = (error) => retryable.has(error?.code) || error instanceof SyntaxError ||
    (Array.isArray(error?.errors) && error.errors.some((item) => retryable.has(item?.code)));
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return await createCheckpointOnce(options); } catch (error) {
      lastError = error;
      if (attempt >= 2 || error?.linkStorage || !transient(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 180 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** Verify the copied package and declaration files against the recorded digests. */
export async function verifyCheckpoint(profileDir, id) {
  const root = rootOf(profileDir);
  const { dir, meta } = await readMetaByDir(root, id);
  const actual = await digestTree(join(dir, 'package'));
  if (actual.files !== meta.package.files || actual.bytes !== meta.package.bytes || actual.sha256 !== meta.package.sha256) {
    throw new Error('恢复点文件校验失败：备份已缺失或被修改');
  }
  if (meta.package.manifestSha256) {
    let manifest;
    try { manifest = await readFile(join(dir, 'package', 'package.json')); } catch { throw new Error('恢复点缺少 package.json'); }
    if (sha256(manifest) !== meta.package.manifestSha256) {
      throw new Error('恢复点 package.json 校验失败');
    }
  }
  await assertDeclarationRecords(dir, meta);
  for (const [file, expected] of Object.entries(meta.configHashes)) {
    let bytes;
    try { bytes = await readFile(join(dir, 'config', file)); } catch { throw new Error(`恢复点缺少配置声明 ${file}`); }
    if (sha256(bytes) !== expected) throw new Error(`恢复点配置声明 ${file} 校验失败`);
  }
  return meta;
}
/** Current package equals snapshot (version alone is insufficient; failed installs leave half-written files). */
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

// ------------------------------------------------ declaration file scoping --
function stripYamlComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === "'" && ch === "'" && line[i + 1] === "'") { i += 1; continue; }
      if (quote === '"' && ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}
function lineRecords(text) {
  const out = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = stripYamlComment(lines[index]).replace(/\s+$/, '');
    if (!trimmed.trim()) continue;
    const indent = /^\s*/.exec(trimmed)[0].length;
    out.push({ raw: trimmed, indent, content: trimmed.slice(indent), index });
  }
  return out;
}
function normalizeDoc(text) {
  return lineRecords(text).map((line) => line.raw).join('\n');
}
function unquote(value) {
  let text = String(value ?? '').trim();
  if (text.length >= 2 && ((text.startsWith("'") && text.endsWith("'")) || (text.startsWith('"') && text.endsWith('"')))) text = text.slice(1, -1);
  return text.trim();
}
function isScalarTarget(value, name) {
  let text = unquote(value);
  if (!text) return false;
  if (text.startsWith('/')) text = text.slice(1);
  return text === name || text.startsWith(`${name}@`) || text.startsWith(`npm:${name}@`);
}
const keyTarget = isScalarTarget;
function splitFlowItems(inner) {
  const parts = [];
  let buffer = '';
  let quote = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      buffer += ch;
      if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") { buffer += inner[i + 1]; i += 1; }
        else quote = null;
      } else if (quote === '"' && ch === '\\') { buffer += inner[i + 1] ?? ''; i += 1; }
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buffer += ch; continue; }
    if (ch === ',') { parts.push(buffer); buffer = ''; continue; }
    buffer += ch;
  }
  parts.push(buffer);
  return parts;
}
function inlineTargetParts(raw, name) {
  const target = [];
  let changed = false;
  let rest = raw;
  const prune = (inner, isMap) => {
    const keep = [];
    let removed = false;
    for (const part of splitFlowItems(inner)) {
      const item = part.trim();
      if (!item) continue;
      const colon = item.indexOf(':');
      const owned = isMap ? colon >= 0 && keyTarget(item.slice(0, colon), name) : isScalarTarget(item, name);
      if (owned) { target.push(item); removed = true; } else keep.push(item);
    }
    return removed ? keep : null;
  };
  rest = rest.replace(/\[([^\[\]]*)\]/g, (whole, inner) => {
    const keep = prune(inner, false);
    if (!keep) return whole;
    changed = true;
    return `[${keep.join(', ')}]`;
  });
  rest = rest.replace(/\{([^{}]*)\}/g, (whole, inner) => {
    const keep = prune(inner, true);
    if (!keep) return whole;
    changed = true;
    return `{${keep.join(', ')}}`;
  });
  const scalar = /^(\s*(?:-\s+)?[^:#]+:\s*)([^\[\]{}]+)$/.exec(rest);
  if (scalar && isScalarTarget(scalar[2], name)) {
    target.push(rest.trim());
    return { rest: null, target };
  }
  if (changed) return { rest: rest.replace(/\s+$/, ''), target };
  return { rest: raw, target };
}

function splitTargetDoc(text, name) {
  const lines = lineRecords(text);
  const rest = [];
  const target = [];
  const removed = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const list = /^-\s*(.*)$/.exec(line.content);
    if (list) {
      const indent = line.indent;
      let j = i + 1;
      while (j < lines.length && lines[j].indent > indent) j += 1;
      const block = lines.slice(i, j);
      const first = list[1].trim();
      let owned = false;
      if (first) {
        const colon = first.indexOf(':');
        if (colon >= 0) {
          const key = unquote(first.slice(0, colon));
          owned = /^(id|name|package|spec)$/.test(key) ? isScalarTarget(first.slice(colon + 1), name) : keyTarget(key, name);
        } else owned = isScalarTarget(first, name);
      }
      if (!owned && j > i + 1) {
        let fieldIndent = Infinity;
        for (let k = i + 1; k < j; k += 1) fieldIndent = Math.min(fieldIndent, lines[k].indent);
        for (let k = i + 1; k < j; k += 1) {
          if (lines[k].indent !== fieldIndent) continue;
          const field = /^(id|name|package|spec):\s*(.+)$/.exec(lines[k].content);
          if (field && isScalarTarget(field[2], name)) { owned = true; break; }
        }
      }
      if (owned) {
        target.push(...block.map((item) => item.raw));
        removed.push(...block.map((item) => item.index));
      }
      else for (const item of block) {
        const inline = inlineTargetParts(item.raw, name);
        if (inline.target.length) {
          target.push(...inline.target);
          if (inline.rest !== null) rest.push(inline.rest);
          else removed.push(item.index);
        } else rest.push(item.raw);
      }
      i = j;
      continue;
    }
    const mapping = /^([^:#][^:]*?):(?:\s*(.*))?$/.exec(line.content);
    if (mapping && keyTarget(mapping[1], name)) {
      const indent = line.indent;
      let j = i + 1;
      while (j < lines.length && lines[j].indent > indent) j += 1;
      target.push(...lines.slice(i, j).map((item) => item.raw));
      removed.push(...lines.slice(i, j).map((item) => item.index));
      i = j;
      continue;
    }
    const inline = inlineTargetParts(line.raw, name);
    if (inline.target.length) {
      target.push(...inline.target);
      if (inline.rest !== null) rest.push(inline.rest);
      else removed.push(line.index);
    } else rest.push(line.raw);
    i += 1;
  }
  return { rest: rest.join('\n').trim(), target: target.join('\n').trim(), hasTarget: target.length > 0, removed };
}
function removeTargetEntries(text, name) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const removed = new Set(splitTargetDoc(text, name).removed);
  return lines.filter((_, index) => !removed.has(index)).join('\n');
}
const plainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
function packageTargetState(object, name) {
  const state = {};
  for (const section of DEP_SECTIONS) {
    const entries = object[section];
    if (plainObject(entries) && Object.prototype.hasOwnProperty.call(entries, name)) state[section] = entries[name];
  }
  return state;
}
function sameTargetState(a, b) {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}
function analyzePackageJson(snapshotText, currentText, name) {
  let snapshot;
  let current;
  try { snapshot = JSON.parse(snapshotText); } catch { return { action: 'conflict', reason: 'package.json 快照无法解析' }; }
  if (!plainObject(snapshot)) return { action: 'conflict', reason: 'package.json 快照不是对象' };
  try { current = JSON.parse(currentText); } catch { return { action: 'conflict', reason: '当前 package.json 无法解析，已保留当前内容' }; }
  if (!plainObject(current)) return { action: 'conflict', reason: '当前 package.json 不是对象，已保留当前内容' };
  const snapshotState = packageTargetState(snapshot, name);
  const currentState = packageTargetState(current, name);
  if (sameTargetState(snapshotState, currentState)) return { action: 'unchanged' };
  for (const section of DEP_SECTIONS) {
    const hasSnapshot = Object.prototype.hasOwnProperty.call(snapshotState, section);
    if (hasSnapshot && current[section] !== undefined && !plainObject(current[section])) {
      return { action: 'conflict', reason: `当前 package.json 的 ${section} 不是对象，已保留当前内容` };
    }
  }
  const merged = JSON.parse(JSON.stringify(current));
  for (const section of DEP_SECTIONS) {
    const hasSnapshot = Object.prototype.hasOwnProperty.call(snapshotState, section);
    const hasCurrent = Object.prototype.hasOwnProperty.call(currentState, section);
    if (hasSnapshot) {
      if (!plainObject(merged[section])) merged[section] = {};
      merged[section][name] = snapshotState[section];
    } else if (hasCurrent && plainObject(merged[section])) delete merged[section][name];
  }
  return { action: 'merge', text: `${JSON.stringify(merged, null, 2)}\n` };
}
function packageSatisfied(snapshotText, currentText, name) {
  let snapshot;
  let current;
  try { snapshot = JSON.parse(snapshotText); } catch { return snapshotText === currentText; }
  try { current = JSON.parse(currentText); } catch { return false; }
  if (!plainObject(snapshot) || !plainObject(current)) return snapshotText === currentText;
  return sameTargetState(packageTargetState(snapshot, name), packageTargetState(current, name));
}

async function analyzeDeclaration(profileDir, meta, file, snapshotBytes) {
  const destination = join(profileDir, file);
  const absent = snapshotBytes === null;
  let info = null;
  try { info = await lstat(destination); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  if (!info) {
    if (absent) return { action: 'unchanged', existed: false };
    return { action: 'safe-replace', existed: false, bytes: Buffer.from(snapshotBytes), mode: null, previous: null, previousHash: null };
  }
  if (info.isSymbolicLink()) return { action: 'conflict', existed: true, reason: `${file} 是符号链接` };
  if (!info.isFile()) return { action: 'conflict', existed: true, reason: `${file} 不是普通文件` };
  const previous = await readFile(destination);
  const previousHash = sha256(previous);
  const mode = info.mode & 0o777;
  if (!absent && previousHash === sha256(snapshotBytes)) return { action: 'unchanged', existed: true, previousHash, mode };
  const currentText = previous.toString('utf8');
  if (file === 'package.json') {
    const verdict = analyzePackageJson(absent ? '{}' : snapshotBytes.toString('utf8'), currentText, meta.name);
    if (verdict.action === 'conflict') return { action: 'conflict', existed: true, reason: verdict.reason };
    if (verdict.action === 'unchanged') return { action: 'unchanged', existed: true, previousHash, mode };
    return { action: 'merge', existed: true, bytes: Buffer.from(verdict.text, 'utf8'), mode, previous, previousHash };
  }
  if (absent) {
    const currentSplit = splitTargetDoc(currentText, meta.name);
    if (!currentSplit.hasTarget) return { action: 'unchanged', existed: true, previousHash, mode };
    if (file === 'pnpm-lock.yaml') return { action: 'conflict', existed: true, reason: `${file} 在恢复点中不存在，现已新增目标插件条目且无法安全合并，已保留当前内容` };
    const restText = removeTargetEntries(currentText, meta.name);
    if (splitTargetDoc(restText, meta.name).hasTarget) return { action: 'conflict', existed: true, reason: `${file} 中的目标插件条目与其他内容混排，无法安全合并，已保留当前内容` };
    return { action: 'merge', existed: true, bytes: Buffer.from(restText, 'utf8'), mode, previous, previousHash };
  }
  const snapshotText = snapshotBytes.toString('utf8');
  if (normalizeDoc(snapshotText) === normalizeDoc(currentText)) {
    return { action: 'safe-replace', existed: true, bytes: Buffer.from(snapshotBytes), mode, previous, previousHash };
  }
  const snapshotSplit = splitTargetDoc(snapshotText, meta.name);
  const currentSplit = splitTargetDoc(currentText, meta.name);
  if ((snapshotSplit.hasTarget || currentSplit.hasTarget) && snapshotSplit.rest === currentSplit.rest) {
    return { action: 'safe-replace', existed: true, bytes: Buffer.from(snapshotBytes), mode, previous, previousHash };
  }
  return { action: 'conflict', existed: true, reason: `${file} 含与目标插件无关的改动，已保留当前内容` };
}

/** Check declarations against the checkpoint, including files absent at snapshot time. */
export async function declarationsSatisfiedByCheckpoint(profileDir, id) {
  const { dir, meta } = await readMetaByDir(rootOf(profileDir), id);
  try { await assertDeclarationRecords(dir, meta); } catch { return false; }
  for (const [file, expected] of Object.entries(meta.configHashes)) {
    let snapshotBytes;
    try { snapshotBytes = await readFile(join(dir, 'config', file)); } catch { return false; }
    if (sha256(snapshotBytes) !== expected) return false;
    let currentBytes;
    try {
      const info = await lstat(join(profileDir, file));
      if (!info.isFile()) return false;
      currentBytes = await readFile(join(profileDir, file));
    } catch { return false; }
    if (sha256(currentBytes) === expected) continue;
    if (file === 'package.json') {
      if (!packageSatisfied(snapshotBytes.toString('utf8'), currentBytes.toString('utf8'), meta.name)) return false;
      continue;
    }
    const snapshotSplit = splitTargetDoc(snapshotBytes.toString('utf8'), meta.name);
    const currentSplit = splitTargetDoc(currentBytes.toString('utf8'), meta.name);
    if (!snapshotSplit.hasTarget && !currentSplit.hasTarget) return false;
    if (snapshotSplit.target !== currentSplit.target) return false;
  }
  for (const file of meta.absentDeclarations ?? []) {
    let info = null;
    try { info = await lstat(join(profileDir, file)); } catch (error) { if (error?.code === 'ENOENT') continue; return false; }
    if (!info.isFile()) return false;
    let currentBytes;
    try { currentBytes = await readFile(join(profileDir, file)); } catch { return false; }
    if (file === 'package.json') {
      if (!packageSatisfied('{}', currentBytes.toString('utf8'), meta.name)) return false;
    } else if (splitTargetDoc(currentBytes.toString('utf8'), meta.name).hasTarget) return false;
  }
  return true;
}
export async function declarationsMatchCheckpoint(profileDir, id) {
  const { dir, meta } = await readMetaByDir(rootOf(profileDir), id);
  try { await assertDeclarationRecords(dir, meta); } catch { return false; }
  for (const [file, expected] of Object.entries(meta.configHashes)) {
    try { if (sha256(await readFile(join(profileDir, file))) !== expected) return false; } catch { return false; }
  }
  for (const file of meta.absentDeclarations ?? []) {
    try { await lstat(join(profileDir, file)); return false; } catch (error) { if (error?.code !== 'ENOENT') return false; }
  }
  return true;
}
export const checkpointInternal = {
  rootOf, readMetaByDir, writeMeta, sha256, digestTree, normalizeRestoreInfo, writeTextAtomic, analyzeDeclaration, copyPackageTree,
  RESTORE_SCHEMA, RESTORE_JOURNAL, RESTORE_BACKUP_DIR, PROFILE_DECLARATIONS,
};
