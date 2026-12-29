/**
 * Host half of the updater bundle (`dsh-updater`).
 *
 * Responsibilities:
 *   1. Read every plugin the profile owns (`pluginManager.listBundles`).
 *   2. Ask the registry (`pluginManager.listVersions`) and each configured
 *      market index (`pluginMarket`) whether a newer version exists.
 *   3. Update silently through `pluginManager.updateBundle`.
 *   4. Publish the report — every failure with the exact stage that failed —
 *      on two loopback API routes the Client half polls.
 *
 * Nothing here throws out of `run()`: a stage that fails is recorded as an
 * error row, because the whole point of the panel is to say where it broke.
 */

import { copyFileSync, readdirSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync, renameSync, realpathSync, unlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import {
  createCheckpoint,
  checkpointSummary,
  declarationsMatchCheckpoint,
  deleteCheckpoint,
  getCheckpoint,
  installedMatchesCheckpoint,
  installedVersionOnDisk,
  listCheckpoints,
  restoreCheckpointFiles,
  setCheckpointStatus,
  verifyCheckpoint,
  safeSpec,
} from './checkpoints.js';

/** Route the Client reads the latest report from. */
const STATUS_PATH = '/api/dsh-updater/status';
/** Route that runs one check-and-update cycle (POST). */
const CHECK_PATH = '/api/dsh-updater/check';
/** Route that re-reads the plugin sources only (POST); cheap self-repair. */
const RETRY_SOURCES_PATH = '/api/dsh-updater/retry-sources';
/** Route that saves the user's background-check settings (POST JSON). */
const SETTINGS_PATH = '/api/dsh-updater/settings';
/** Route that runs one explicit per-plugin action (POST JSON). */
const ACTION_PATH = '/api/dsh-updater/action';
/** Route that returns this machine's portable setup document. */
const EXPORT_PATH = '/api/dsh-updater/export';
/** Route that applies another device's document (POST JSON). */
const IMPORT_PATH = '/api/dsh-updater/import';
/** Route that adds or removes one plugin source (POST JSON). */
const SOURCES_PATH = '/api/dsh-updater/sources';
/** Route that reveals a local plugin path in the system file manager (POST JSON). */
const OPEN_PATH = '/api/dsh-updater/open';
/** Route that upgrades every row with a known newer version (POST). */
const UPGRADE_ALL_PATH = '/api/dsh-updater/upgrade-all';
/** Cooperatively stop a batch after its in-flight package operation settles. */
const UPGRADE_ALL_CANCEL_PATH = '/api/dsh-updater/upgrade-all/cancel';
/** Route that reports the signed-in account and the account snapshot state. */
const ACCOUNT_PATH = '/api/dsh-updater/account';
/** Route that writes this machine's setup into the account snapshot (POST). */
const ACCOUNT_SAVE_PATH = '/api/dsh-updater/account/save';
/** Route that compares the account snapshot with this machine (GET). */
const ACCOUNT_PREVIEW_PATH = '/api/dsh-updater/account/preview';
/** Route that installs the selected snapshot plugins (POST JSON). */
const ACCOUNT_APPLY_PATH = '/api/dsh-updater/account/apply';
/** Route that dismisses or restores reported problems (POST JSON). */
const ACK_PATH = '/api/dsh-updater/ack';
/**
 * The updater can upgrade its own npm installation, but never a local link,
 * file or Git checkout. The Host's plugin manager owns the HMR hand-off and
 * restores the previous package if activation fails.
 */
const SELF_NAME = 'dsh-panel-updater';
/** Delay before the first silent check after the Host starts. */
const STARTUP_DELAY_MS = 8_000;
/** Repeat interval for silent checks. */
const DEFAULT_INTERVAL_MS = 2 * 60 * 60 * 1000;
/** How many market entries one index page asks for. */
const MARKET_PAGE_LIMIT = 100;
/** How many tries one index's first page gets before the source is called dead. */
const SOURCE_ATTEMPTS = 3;
/** Backoff between those tries; a flaky connect timeout deserves a second look. */
const SOURCE_RETRY_BACKOFF_MS = 700;
/** Longest package-manager output echoed back in one error row. */
const MAX_DETAIL = 900;
/** Upper bound for one registry lookup, so a hung source cannot stall a cycle. */
const LOOKUP_TIMEOUT_MS = 15_000;
/** How long a request waits before answering with the cycle still running. */
const ROUTE_WAIT_MS = 12_000;
/** Identifies the loaded host generation; the panel shows it in the footer. */
const BUILD = 46;
/** The published package version, read once so the panel can show it. */
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

/** Latest report, kept across plugin reloads in this process. */
const report = {
  running: false,
  /** Monotonic count of successful installs in this Host process. The client
   * uses it to reload exactly once after any update path, including silent
   * background updates and the asynchronous "upgrade all" batch. */
  installSeq: 0,
  startedAt: null,
  finishedAt: null,
  trigger: null,
  plugins: [],
  sources: [],
  errors: [],
  counts: { checked: 0, updated: 0, current: 0, skipped: 0, failed: 0, warned: 0 },
  runtime: { manager: false, market: false, build: BUILD, version: VERSION, hostVersion: null, capabilities: null },
  settings: null,
  lastAction: null,
  sync: null,
  upgradeAll: null,
  accountSync: null,
  lastRunFailed: false,
  /** Outcome of the most recent self-update, recovered across HMR reloads. */
  selfUpdate: null,
};

/** Read one text field defensively from an unknown config object. */
function readNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Render any thrown value as one line of text. */
function messageOf(error) {
  if (error instanceof Error) return error.message || String(error);
  if (error === undefined || error === null) return 'unknown error';
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Replace a small JSON/text state file atomically. Keep the previous readable
 * copy as `.bak` so a torn write does not silently turn history, the
 * self-update hand-off or an account snapshot into "empty".
 */
function writeTextAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    writeFileSync(temporary, text, 'utf8');
    if (existsSync(file)) {
      try {
        JSON.parse(readFileSync(file, 'utf8'));
        copyFileSync(file, `${file}.bak`);
      } catch {
        /* never replace a good backup with an unreadable primary */
      }
    }
    renameSync(temporary, file);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* temp may not exist */ }
    throw error;
  }
}

function readJsonWithBackup(file) {
  for (const candidate of [file, `${file}.bak`]) {
    try {
      return JSON.parse(readFileSync(candidate, 'utf8'));
    } catch {
      /* try the last readable backup */
    }
  }
  return null;
}

/** A Host package operation is only successful when it actually applied. */
function changeFailed(change) {
  return (
    !change ||
    change.application === 'failed' ||
    change.application === 'cancelled' ||
    Boolean(change.error)
  );
}

function changeFailureText(change, fallback = 'update failed') {
  const error = change?.error;
  const detail = error?.diagnostic || error?.message || error?.code;
  if (detail) return detail;
  if (change?.application === 'cancelled') return '更新被宿主取消，未完成应用';
  return fallback;
}

/** Keep the tail of a long diagnostic; package-manager failures put the cause last. */
function tail(text) {
  const value = String(text ?? '');
  return value.length <= MAX_DETAIL ? value : `…${value.slice(value.length - MAX_DETAIL)}`;
}

/** Parse `1.2.3` / `1.2.3-rc.1` into comparable parts; null when it is not a version. */
function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(value ?? '').trim(),
  );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

/** Semver comparison for the shapes a plugin registry publishes; null when unparsable. */
function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const length = Math.max(a.pre.length, b.pre.length);
  for (let index = 0; index < length; index += 1) {
    const one = a.pre[index];
    const two = b.pre[index];
    if (one === undefined) return -1;
    if (two === undefined) return 1;
    if (one === two) continue;
    const oneNumeric = /^\d+$/.test(one);
    const twoNumeric = /^\d+$/.test(two);
    if (oneNumeric && twoNumeric) return Number(one) < Number(two) ? -1 : 1;
    if (oneNumeric) return -1;
    if (twoNumeric) return 1;
    return one < two ? -1 : 1;
  }
  return 0;
}

/**
 * The facts `connection.admit` expects: headers, the socket, and an absolute
 * `url` — what the host's own webserver gate hands the same check. The incoming
 * request's `url` is only a path, so passing it straight to `admit` fails the
 * Host/Origin fence and every route answers 403.
 */
function admissionFacts(request) {
  const host = request.headers.host ?? 'localhost';
  const scheme = request.socket?.encrypted === true ? 'https' : 'http';
  let url;
  try {
    url = new URL(request.url ?? '/', `${scheme}://${host}`).href;
  } catch {
    url = `${scheme}://localhost/`;
  }
  return {
    method: request.method ?? 'GET',
    headers: request.headers,
    socket: request.socket,
    url,
  };
}

/**
 * Admit one request to this plugin's routes.
 *
 * A browser carrier authenticates every request with a signed,
 * authority-bound cookie and refuses cross-site or rebound Hosts; the
 * `connection` service owns that check, so this plugin asks it rather than
 * re-implementing a fence. `admit` returns the live Peer or a 401/403 verdict,
 * and 401 (no cookie) is a different answer than 403 (untrusted Host/Origin),
 * which the panel needs to tell apart.
 *
 * There is no socket-address fallback. A loopback peer proves only that the
 * connection came from this machine, which is exactly what a rebound page, a
 * rogue local process, or a cross-site request also has: without the browser
 * session, a request is refused. So a tree with no `connection` service at all
 * answers 503 instead of trusting the peer — the routes simply do not serve
 * callers they cannot authenticate.
 *
 * @returns the Peer (or `true` when the caller needs none) on success, `null`
 * after the rejection has already been written.
 */

function authorize(ctx, request, response) {
  let connection;
  let lookupFailed = false;
  try {
    connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined;
  } catch (error) {
    lookupFailed = true;
    connection = undefined;
    writeJson(response, 503, {
      ok: false,
      error: 'the DSH session service could not be reached',
      hint: 'this plugin does not fall back to a socket-address check',
      detail: error && error.message ? error.message : String(error),
    });
  }
  if (lookupFailed) return null;
  if (!connection) {
    writeJson(response, 503, {
      ok: false,
      error: 'the DSH session service is not available',
      hint: 'this plugin answers only authenticated browser sessions; no route serves an unauthenticated caller',
    });
    return null;
  }
  if (typeof connection.admit !== 'function') {
    // A connection service exists but does not expose admission: that is a
    // version mismatch, not a reason to trust the socket more.
    writeJson(response, 503, {
      ok: false,
      error: 'the DSH session service exposes no admission API',
      hint: 'update DSH; this plugin will not fall back to a loopback-only check',
    });
    return null;
  }
  {
    let admission;
    try {
      admission = connection.admit(admissionFacts(request));
    } catch (error) {
      writeJson(response, 403, {
        ok: false,
        error: `session check failed: ${error && error.message ? error.message : String(error)}`,
      });
      return null;
    }
    if (admission && typeof admission === 'object' && 'rejection' in admission) {
      const status = admission.rejection === 401 ? 401 : 403;
      writeJson(response, status, {
        ok: false,
        error: status === 401 ? 'unauthenticated session' : 'forbidden',
        hint:
          status === 401
            ? 'open the panel from the DSH window so the signed browser session cookie is sent'
            : 'this request came from an untrusted host or origin',
      });
      return null;
    }
    return admission && admission.peer ? admission.peer : true;
  }
}

/**
 * A runner for background work that can safely install packages.
 *
 * Two runtimes exist. With the HMR service, every timer created while a plugin
 * activates carries that transaction, and `updateBundle` refuses to start one
 * inside it, so the cycle must leave the store first. Without the HMR service
 * there is no transaction at all: `updateBundle` installs over the running copy
 * and reports `restart-required`, so a scheduled cycle may install directly.
 * Only the uncertain middle case — an HMR service with an unreachable store —
 * stays read-only, and the panel run then installs.
 */
function backgroundScope(ctx) {
  const hmr = ctx.get('hmr');
  if (!hmr) {
    return { canInstall: true, inherited: () => null, run: (callback) => callback() };
  }
  const storage = Reflect.get(hmr, 'executing');
  if (storage && typeof storage.exit === 'function') {
    return {
      canInstall: true,
      /** Whether the caller's context still carries a transaction. */
      inherited: () => Boolean(storage.getStore?.()),
      run: (callback) => storage.exit(callback),
    };
  }
  return { canInstall: false, inherited: () => null, run: (callback) => callback() };
}

/** Answer one JSON response, never cached. */
function writeJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  response.end(text);
}

/** Collect a small JSON object body; invalid input settles with a marker. */
function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > 512 * 1024) {
        chunks.length = 0;
        // Keep draining the stream so the Host can still send our 413 JSON
        // response. Destroying the request here leaves this Promise pending.
        request.resume();
        finish({ __invalid: true, __tooLarge: true });
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (settled) return;
      if (size === 0) return finish({});
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return finish({ __invalid: true });
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return finish({ __invalid: true });
      }
      finish(parsed);
    });
    request.on('aborted', () => finish({ __invalid: true }));
    request.on('error', () => finish({ __invalid: true }));
  });
}

function rejectInvalidBody(response, body) {
  if (!body?.__invalid) return false;
  writeJson(response, body.__tooLarge ? 413 : 400, {
    ok: false,
    error: body.__tooLarge ? '请求体过大（上限 512 KiB）' : '请求体必须是合法的 JSON 对象',
  });
  return true;
}

/**
 * Roots a reveal request may name: the running profile, the DSH home, and the
 * on-disk location of every locally installed plugin.
 */
async function revealRoots(manager) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const roots = [profileRoot(), home];
  try {
    // listBundles() is asynchronous in the running Host. Iterating its Promise
    // used to throw, get swallowed below, and leave every live `link:` target
    // outside the allow-list even though the row displayed that very path.
    const bundles = manager ? await manager.listBundles() : [];
    for (const bundle of Array.isArray(bundles) ? bundles : []) {
      const source = String(bundle.source ?? '');
      if (!/^(file|link):/i.test(source)) continue;
      const cleaned = source.replace(/^(file|link):(\/\/)?/i, '');
      if (cleaned) roots.push(resolve(cleaned));
    }
  } catch {
    /* a manager without bundles contributes no root */
  }
  return roots;
}

/**
 * Whether one path may be revealed: it stays inside an allowed root, and it
 * never names a network share. A UNC path (`\\\\host\\share`) makes the file
 * manager contact a remote host and offer the local account to it, which is the
 * one reveal that must never happen — not even from an authenticated panel.
 */
export function revealAllowed(target, roots) {
  const value = String(target ?? '').trim();
  if (!value) return false;
  if (/^[\\/]{2}/.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) return false;
  const canonical = (path) => {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  };
  const full = canonical(value);
  return roots.some((root) => {
    const base = canonical(root);
    return full === base || full.startsWith(base.endsWith(sep) ? base : `${base}${sep}`);
  });
}

/**
 * Reveal one path in the system file manager.
 * A browser page cannot open a folder, so the Host does it on the user's click;
 * the path must exist, which also rejects anything that is not a real location.
 */
function revealPath(target) {
  const value = String(target ?? '').trim();
  if (!value) return { ok: false, error: '路径为空' };
  let isDirectory = false;
  try {
    if (!existsSync(value)) return { ok: false, error: `路径不存在：${value}` };
    isDirectory = statSync(value).isDirectory();
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
  let command;
  let args;
  if (process.platform === 'win32') {
    // A folder opens as itself; a file is revealed inside its folder so the
    // system does not hand a .tgz to whichever archiver is installed.
    command = 'explorer.exe';
    args = isDirectory ? [value] : [`/select,${value}`];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = isDirectory ? [value] : ['-R', value];
  } else {
    command = 'xdg-open';
    args = [isDirectory ? value : join(value, '..')];
  }
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch (error) {
    return { ok: false, error: messageOf(error) };
  }
  return { ok: true, path: value, directory: isDirectory };
}

/** Where account snapshots live: one directory per account, inside the DSH home. */
function syncRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'updater-sync');
}

/** Whether the snapshot directory sits inside a folder that syncs on its own. */
function detectSyncedFolder(root) {
  const value = String(root ?? '').toLowerCase();
  const known = [
    ['onedrive', 'OneDrive'],
    ['dropbox', 'Dropbox'],
    ['google drive', 'Google Drive'],
    ['googledrive', 'Google Drive'],
    ['nutstore', '坚果云'],
    ['jianguoyun', '坚果云'],
    ['synologydrive', 'Synology Drive'],
    ['icloud', 'iCloud Drive'],
    ['baidunetdisk', '百度网盘'],
  ];
  for (const [needle, label] of known) {
    if (value.includes(needle)) return label;
  }
  return null;
}

/** Read the signed-in account identity without exposing credentials. */
async function readAccount(ctx) {
  const account = ctx.get('deepseekAccount');
  if (!account) return { available: false, signedIn: false, userId: null, deviceId: null };
  let signedIn = false;
  try {
    const view = await account.getState();
    signedIn = Boolean(view && view.status === 'credential-stored');
  } catch {
    signedIn = false;
  }
  let userId = null;
  let deviceId = null;
  try {
    const identity = await account.getDeviceIdentity();
    if (identity) {
      userId = identity.userId ? String(identity.userId) : null;
      deviceId = identity.deviceId ? String(identity.deviceId) : null;
    }
  } catch {
    /* identity is optional */
  }
  return { available: true, signedIn, userId, deviceId };
}

/** The snapshot file for one account key; the key is sanitized into a folder name. */
function accountSnapshotFile(key) {
  let safe = String(key ?? '')
    .replace(/[^A-Za-z0-9._@-]/g, '_')
    .slice(0, 120);
  // `.` and `..` survive the character filter and would escape syncRoot().
  if (safe === '' || safe === '.' || safe === '..' || /^\.+$/.test(safe)) safe = 'anonymous';
  return join(syncRoot(), safe, 'setup.json');
}

/** Which kind of source a spec names. */
function sourceKind(spec) {
  const value = String(spec ?? '');
  if (/^(file|link):/i.test(value)) return 'local';
  if (/^(git\+|git:|https?:\/\/[^\s]*\.git|git@)/i.test(value)) return 'git';
  return 'registry';
}

function validRemoteGitSpec(value) {
  if (/^git@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?:[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(value)) return true;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (!parsed.hostname || parsed.pathname === '/' || parsed.pathname.includes('//')) return false;
  if (parsed.protocol === 'git+https:') return !parsed.username && !parsed.password;
  if (parsed.protocol === 'git+ssh:') {
    return !parsed.password && (!parsed.username || parsed.username === 'git');
  }
  return false;
}

function validHttpsArchive(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    Boolean(parsed.hostname) &&
    !parsed.username &&
    !parsed.password &&
    !parsed.pathname.includes('//') &&
    /\.(?:tgz|tar\.gz|git)$/i.test(parsed.pathname)
  );
}

/** Whether a snapshot spec may be installed on this machine. */
export function installableSpec(spec) {
  const value = String(spec ?? '').trim();
  if (!value || value.length > 2048 || /\s/.test(value)) return false;
  // safeSpec keeps the address-like `git@` SSH username but strips real
  // userinfo and query/fragment tokens. Any change means the spec carried
  // something we must not copy to another machine, so reject it.
  if (safeSpec(value) !== value) return false;
  if (/^(file|link):/i.test(value)) return false;
  if (/^[\\/~]/.test(value)) return false;
  const pkg = String.raw`(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*`;
  const version = String.raw`[0-9A-Za-z*^~<>=|.+_-]+`;
  const plain = new RegExp(String.raw`^${pkg}(?:@${version})?$`, 'i');
  const npm = new RegExp(String.raw`^npm:${pkg}(?:@${version})?$`, 'i');
  const alias = new RegExp(String.raw`^${pkg}@npm:${pkg}(?:@${version})?$`, 'i');
  if (plain.test(value) || npm.test(value) || alias.test(value)) return true;
  if (/^(?:git\+(?:https|ssh):\/\/|git@)/i.test(value)) return validRemoteGitSpec(value);
  // Portable imports are HTTPS-only. Plain HTTP archives and git remotes can
  // be swapped in transit before the installer ever sees them.
  return /^https:\/\//i.test(value) && validHttpsArchive(value);
}

function registryTargetName(spec) {
  let value = String(spec ?? '');
  value = value.replace(/^npm:/i, '');
  const slash = value.startsWith('@') ? value.indexOf('/') : -1;
  const at = value.lastIndexOf('@');
  if (at > slash) value = value.slice(0, at);
  return value;
}

/** Build the exact install spec for a snapshot entry, preserving npm aliases. */
export function portableInstallSpec(name, remote, fallback = '') {
  const candidate = String(remote && remote.spec ? remote.spec : fallback ?? '').trim();
  if (!name || !installableSpec(candidate)) return null;
  if (/^(?:git\+|git:|https?:\/\/|git@)/i.test(candidate)) return candidate;
  const aliasAt = candidate.indexOf('@npm:');
  const targetSpec = aliasAt > 0 ? `npm:${candidate.slice(aliasAt + 5)}` : candidate;
  if (registryTargetName(targetSpec) === name) return targetSpec;
  const normalizedTarget = /^npm:/i.test(targetSpec) ? targetSpec : `npm:${targetSpec}`;
  return `${name}@${normalizedTarget}`;
}

/**
 * Find a spec another device could actually install this plugin from.
 *
 * A local `file:` install is not portable, but the plugin usually still has a
 * source: a market entry that names an installable spec, or a public repository.
 * Only when neither exists is the plugin genuinely manual.
 */
function resolveRemoteSpec(bundle, listed, manifest) {
  const raw = String(bundle.source ?? '');
  const safe = safeSpec(raw);
  const local = /^(file|link):/i.test(raw);
  if (!local) {
    if (/^(git\+|git:|https?:\/\/[^\s]*\.git|git@)/i.test(raw)) {
      return { spec: safe, kind: 'git', from: 'source' };
    }
    return { spec: safe || `${bundle.name}@${bundle.version}`, kind: 'registry', from: 'source' };
  }
  if (listed && listed.installSpec && installableSpec(listed.installSpec)) {
    return { spec: listed.installSpec, kind: 'registry', from: 'market' };
  }
  const repo = repositoryUrl(manifest && manifest.repository) ?? repositoryUrl(listed && listed.repository);
  if (repo) return { spec: `git+${repo}.git`, kind: 'git', from: 'repository' };
  if (listed && listed.version) {
    return { spec: `${bundle.name}@${listed.version}`, kind: 'registry', from: 'market-version' };
  }
  return null;
}

/**
 * Whether a plugin can run on the requesting device.
 * The package declares this through `dsh.compatibility.profiles` and the client
 * platform; a package that declares nothing is allowed but flagged as unknown.
 * Snapshots carry this metadata so a device can judge a plugin it has not
 * installed yet.
 */
function platformSupport(meta, device) {
  const profiles = Array.isArray(meta?.profiles) ? meta.profiles : null;
  const clientPlatform = typeof meta?.client === 'string' ? meta.client : null;
  if (!profiles && !clientPlatform) return { compatible: true, reason: 'undeclared' };
  if (device === 'mobile') {
    if (profiles && profiles.length > 0 && !profiles.includes('web')) {
      return { compatible: false, reason: `desktop-only (${profiles.join('/')})` };
    }
    if (clientPlatform === 'desktop') {
      return { compatible: false, reason: 'desktop client only' };
    }
  }
  return { compatible: true, reason: profiles ? profiles.join('/') : clientPlatform };
}

/** Extract the platform metadata a snapshot stores for one package. */
function platformMeta(manifest) {
  const dsh = manifest && manifest.dsh ? manifest.dsh : {};
  return {
    profiles: Array.isArray(dsh.compatibility && dsh.compatibility.profiles)
      ? dsh.compatibility.profiles
      : null,
    client: dsh.client && typeof dsh.client.platform === 'string' ? dsh.client.platform : null,
  };
}

/** Snapshot for the Client; a copy so route output cannot be mutated by readers. */function snapshot() {
  return {
    running: report.running,
    installSeq: report.installSeq,
    retryingSources: Boolean(report.retryingSources),
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
    trigger: report.trigger,
    plugins: report.plugins.map((row) => ({ ...row })),
    sources: report.sources.map((row) => ({ ...row })),
    errors: report.errors.map((row) => ({ ...row })),
    source: report.lastAction,
    settings: report.settings,
    sync: report.sync,
    // Progress is derived from committed items so a polling client sees each
    // plugin at the same instant it appears in the result list.
    upgradeAll: report.upgradeAll
      ? {
          ...report.upgradeAll,
          processed: Array.isArray(report.upgradeAll.items) ? report.upgradeAll.items.length : 0,
          remaining: Math.max(
            0,
            (Number(report.upgradeAll.total) || 0) -
              (Array.isArray(report.upgradeAll.items) ? report.upgradeAll.items.length : 0),
          ),
        }
      : null,
    accountSync: report.accountSync,
    counts: { ...report.counts },
    runtime: { ...report.runtime },
    lastRunFailed: report.lastRunFailed,
    selfUpdate: report.selfUpdate ? { ...report.selfUpdate } : null,
    /** Problem keys the user dismissed; the panel offers to restore them. */
    ignored: [...(readSettings().ignored ?? [])],
  };
}

/** Reset the mutable parts of the report for a new cycle. */
function resetReport(trigger) {
  report.running = true;
  report.startedAt = Date.now();
  report.finishedAt = null;
  report.trigger = trigger;
  report.plugins = [];
  report.sources = [];
  report.errors = [];
  report.counts = { checked: 0, updated: 0, current: 0, skipped: 0, failed: 0, warned: 0 };
  report.lastRunFailed = false;
}

/** Record one failure, or one warning that does not block updating. */
function pushError(stage, target, message, detail, extra) {
  const severity = extra?.severity === 'warning' ? 'warning' : 'error';
  const key = ignoreKey(stage, target);
  // A dismissed problem stays in the report but flagged, so "show ignored again"
  // brings it back without waiting for another cycle — and it stops counting.
  const suppressed = (readSettings().ignored ?? []).includes(key);
  report.errors.push({
    stage,
    target: target ?? null,
    key,
    ignored: suppressed,
    message: messageOf(message),
    detail: detail ? tail(detail) : null,
    severity,
    hint: extra?.hint ?? null,
    at: Date.now(),
  });
  if (suppressed) return;
  if (severity === 'error') {
    report.counts.failed += 1;
  } else {
    report.counts.warned = (report.counts.warned ?? 0) + 1;
  }
}

// ---------------------------------------------------------------- package links --

/**
 * Candidate `node_modules` roots for the running profile.
 * A Host started from the desktop app does not carry the shell's `DSH_*`
 * variables, so the home directory layout is probed as well instead of
 * silently losing every package's manifest.
 */
function profileNodeModulesRoots() {
  const roots = [];
  const push = (value) => {
    if (typeof value === 'string' && value && !roots.includes(value)) roots.push(value);
  };
  if (process.env.DSH_PROFILE_DIR) push(join(process.env.DSH_PROFILE_DIR, 'node_modules'));
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const profile = process.env.DSH_PROFILE;
  if (profile) push(join(home, 'profiles', profile, 'node_modules'));
  push(join(home, 'profiles', 'desktop', 'node_modules'));
  push(join(home, 'profiles', 'web', 'node_modules'));
  return roots;
}

const manifestCache = new Map();

/**
 * Versions already refused by the Host as unusable (for example a release that
 * requires a newer DSH). Retrying them every cycle cannot succeed, so the pair
 * is remembered and later cycles skip it without touching the installer.
 */
const blockedVersions = new Map();

/** Read one installed package manifest; `null` when it cannot be read. */
function readManifest(name) {
  if (manifestCache.has(name)) return manifestCache.get(name);
  let manifest = null;
  if (typeof name === 'string' && name && !name.includes('..')) {
    for (const root of profileNodeModulesRoots()) {
      try {
        manifest = JSON.parse(readFileSync(join(root, name, 'package.json'), 'utf8'));
        break;
      } catch {
        manifest = null;
      }
    }
  }
  manifestCache.set(name, manifest);
  return manifest;
}

/** Turn a `repository` field of any common shape into an openable https URL. */
function repositoryUrl(raw) {
  const value = typeof raw === 'string' ? raw : raw?.url;
  if (typeof value !== 'string' || !value.trim()) return null;
  let url = value.trim().replace(/^git\+/, '');
  const shorthand = /^(github|gitlab|bitbucket):(.+)$/i.exec(url);
  if (shorthand) {
    const host = shorthand[1].toLowerCase();
    url = `https://${host}.com/${shorthand[2]}`;
  }
  if (/^git:\/\//i.test(url)) url = `https://${url.slice(6)}`;
  if (/^ssh:\/\/git@/i.test(url)) url = `https://${url.replace(/^ssh:\/\/git@/i, '')}`;
  if (/^git@[^:]+:/i.test(url)) url = `https://${url.slice(4).replace(':', '/')}`;
  url = url.replace(/\.git$/, '').replace(/\/+$/, '');
  const clean = safeSpec(url);
  return /^https?:\/\//i.test(clean) ? clean : null;
}

/** The public package page, used when a package names no home of its own. */
function packagePage(name) {
  return `https://www.npmjs.com/package/${name}`;
}

/**
 * Split an npm alias spec into the package that is actually published.
 * pnpm records it as `<alias>@npm:<real-name>@<version>`, and a hand-written
 * `npm:<real-name>@<version>` means the same thing, so both shapes are read.
 */
function aliasTarget(spec) {
  const raw = String(spec ?? '');
  const marker = raw.indexOf('npm:');
  if (marker < 0) return null;
  const rest = raw.slice(marker + 4);
  if (!rest) return null;
  const at = rest.lastIndexOf('@');
  if (at <= 0) return { name: rest, version: null };
  return { name: rest.slice(0, at), version: rest.slice(at + 1) };
}

/**
 * Install spec for a newer version of an npm-alias bundle (`name: npm:@scope/real`),
 * or null when the bundle is not an alias. `updateBundle(name, version)` would look
 * the local alias name up in the registry and fail, so the alias form is rebuilt.
 */
function aliasInstallSpec(bundle, version) {
  const alias = aliasTarget(bundle.source);
  if (!alias || !alias.name || alias.name === bundle.name) return null;
  return `${bundle.name}@npm:${alias.name}@${version}`;
}

/**
 * Recognise the standard npm tarball URLs used by compatible registry mirrors.
 * A direct https tarball is otherwise opaque to DSH's manager (it reports the
 * bundle as "not-updatable"), even though its name still resolves on npm.
 * Only known npm registries are trusted here; arbitrary archive URLs stay
 * unverified rather than being compared with an unrelated package of the same
 * name.
 */
const NPM_ARCHIVE_HOSTS = new Set(['registry.npmjs.org', 'registry.npmmirror.com']);

function npmArchiveSource(bundle) {
  const raw = String(bundle?.source ?? '');
  const name = String(bundle?.name ?? '');
  if (!raw || !name) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || !NPM_ARCHIVE_HOSTS.has(url.hostname.toLowerCase())) {
    return null;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const prefix = `/${name}/-/`;
  if (!pathname.startsWith(prefix)) return null;
  const filename = pathname.slice(prefix.length);
  const leaf = name.includes('/') ? name.split('/').pop() : name;
  if (!filename || filename.includes('/') || !filename.startsWith(`${leaf}-`) || !filename.endsWith('.tgz')) return null;
  return { name, url: safeSpec(raw) };
}

/**
 * The replacement spec for sources that `updateBundle` cannot move directly:
 * npm aliases need their alias rebuilt, while npm mirror archives need to be
 * replaced by an exact registry version.
 */
function replacementInstallSpec(bundle, version) {
  const aliasSpec = aliasInstallSpec(bundle, version);
  if (aliasSpec) return aliasSpec;
  return npmArchiveSource(bundle) ? `${bundle.name}@${version}` : null;
}

/**
 * Replace one installed npm version with another exact version.
 *
 * `updateBundle` is upgrade-only, and `installBundle` refuses a package that is
 * already a dependency ("already-installed"). Aliases therefore have to be
 * removed and re-added; registry rollbacks need the same operation because the
 * target is older, not newer. If installing the requested version fails, put
 * the previous exact version back so a failed move never leaves the plugin
 * missing. A restoration failure is reported instead of being hidden.
 */
async function reinstallBundleVersion(manager, name, bundle, spec) {
  const alias = aliasTarget(bundle.source);
  const archive = npmArchiveSource(bundle);
  const previousSpec =
    alias && alias.name
      ? `${name}@npm:${alias.name}@${bundle.version}`
      : archive
        ? archive.url
        : `${name}@${bundle.version}`;
  let removal;
  try {
    removal = await manager.removeBundle(name);
  } catch (error) {
    return { result: { application: 'failed', error: { code: 'operation-error', diagnostic: messageOf(error) } } };
  }
  if (removal && (removal.application === 'failed' || removal.application === 'cancelled' || removal.error)) {
    return { result: removal };
  }
  let installed;
  try {
    installed = await manager.installBundle(spec);
  } catch (error) {
    installed = { application: 'failed', error: { code: 'operation-error', diagnostic: messageOf(error) } };
  }
  const application = installed && installed.application;
  const error = installed && installed.error;
  if (application !== 'failed' && application !== 'cancelled' && !error) {
    return { result: installed ?? { application } };
  }
  let restored = null;
  try {
    restored = await manager.installBundle(previousSpec);
  } catch (restoreError) {
    restored = { application: 'failed', error: { code: 'operation-error', diagnostic: messageOf(restoreError) } };
  }
  const restoredOk =
    restored && restored.application !== 'failed' && restored.application !== 'cancelled' && !restored.error;
  if (!restoredOk) {
    const restoreReason = restored?.error?.diagnostic || restored?.error?.message || restored?.error?.code || '未知原因';
    return {
      result: {
        application: 'failed',
        error: {
          code: 'restore-failed',
          diagnostic: `${error?.diagnostic || error?.message || error?.code || `安装 ${spec} 失败`}；恢复 ${name}@${bundle.version} 也未成功：${restoreReason}`,
        },
      },
    };
  }
  return { result: installed ?? { application: 'failed', error: { code: 'operation-error' } } };
}

/**
 * Resolve where a plugin row should point.
 * `intro` prefers the package's own homepage, then its repository, then the
 * package page; `source` is the install origin (registry page, Git URL, or the
 * local path a `file:` / `link:` install points at) so the row can explain itself.
 */
function buildLinks(bundle, listed) {
  const manifest = readManifest(bundle.name) ?? {};
  const repo =
    repositoryUrl(manifest.repository) ??
    repositoryUrl(listed?.repository) ??
    null;
  const declaredHome = typeof manifest.homepage === 'string' ? manifest.homepage.trim() : '';
  const cleanHome = safeSpec(declaredHome);
  const home = /^https?:\/\//i.test(cleanHome) ? cleanHome : null;
  const raw = String(bundle.source ?? '');
  // An npm alias is published under another name; point the reader there.
  const alias = aliasTarget(raw);
  const publishedName = alias && alias.name ? alias.name : bundle.name;
  let source = null;
  let sourceText = raw;
  // `link:` is pnpm's live link to a local directory; `file:` may point at a
  // directory or a packed tarball. Both are local installs, not npm packages.
  const local = /^(file|link):/i.test(raw);
  if (local) {
    source = null;
    sourceText = raw.replace(/^(file|link):(\/\/)?/i, '');
  } else if (/^https?:\/\//i.test(raw)) {
    source = safeSpec(raw);
  } else if (bundle.update === 'git' || /^git(\+|@|:)|\.git$/i.test(raw)) {
    source = repositoryUrl(raw) ?? repo;
  } else {
    source = packagePage(publishedName);
  }
  return {
    // A private local package such as `@local/...` has no npm page. Never send
    // its introduction link to a registry URL that does not exist.
    intro: home ?? repo ?? (local ? null : packagePage(publishedName)),
    repository: repo,
    source,
    // Only a local install has a path to reveal in the file manager. Registry
    // and Git specs are not paths, even though they are useful as diagnostics.
    sourceText: local ? sourceText || null : null,
    local,
    // Every installed plugin has a local directory, including registry and Git
    // installs. The panel offers this for the file-manager button; revealRoots
    // already allows the profile directory and each live local link target.
    localPath: local
      ? sourceText || null
      : bundle.availability === 'profile' && bundle.name
        ? join(profileRoot(), 'node_modules', ...String(bundle.name).split('/').filter(Boolean))
        : null,
    alias: publishedName !== bundle.name ? publishedName : null,
  };
}

/**
 * When this profile last installed the package, read from the directory the
 * package occupies. It is an approximation (pnpm rewrites the link on install),
 * but it is the only timestamp a profile reliably carries.
 */
function installedMoment(name) {
  const parts = String(name ?? '').split('/').filter(Boolean);
  if (parts.length === 0) return null;
  try {
    return statSync(join(profileRoot(), 'node_modules', ...parts)).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * The running Harness version, read from the installed package. A plugin release
 * refused for "needs a newer Host" must be retried once the Host actually moves.
 * Prefer the profile's active runtime version, then fall back to the installed
 * package for older hosts that do not expose profileContext.
 */
function harnessVersion(ctx) {
  // DSH exposes the exact running version to profiles without relying on an
  // environment variable that may belong only to shell tools.
  try {
    const runtime = ctx && typeof ctx.get === 'function' ? ctx.get('profileContext')?.runtimeVersion : null;
    if (typeof runtime === 'string' && runtime.trim()) return runtime.trim();
  } catch {
    /* Fall through to the installed manifest. */
  }
  const dir = process.env.DSH_INSTALL_DIR;
  if (!dir) return null;
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' ? manifest.version : null;
  } catch {
    return null;
  }
}

/**
 * Describe the Host interfaces this process actually exposes. DSH evolves
 * between releases, so the panel checks capabilities instead of assuming that
 * an older or newer pluginManager has every method this release knows about.
 * Method names are reported, never function objects or service internals.
 */
const MANAGER_METHODS = [
  'listBundles',
  'listPlugins',
  'listVersions',
  'updateBundle',
  'installBundle',
  'removeBundle',
  'setBundleEnabled',
  'setPluginEnabled',
];
const MARKET_METHODS = ['listIndexes', 'setIndexes', 'search'];

function probeCapabilities(ctx) {
  const inspect = (serviceName, methods) => {
    let service;
    try {
      service = typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined;
    } catch {
      service = undefined;
    }
    const present = {};
    for (const method of methods) {
      present[method] = Boolean(service && typeof service[method] === 'function');
    }
    return {
      available: Boolean(service),
      methods: present,
      missing: methods.filter((method) => !present[method]),
    };
  };
  return {
    dsh: harnessVersion(ctx),
    pluginManager: inspect('pluginManager', MANAGER_METHODS),
    pluginMarket: inspect('pluginMarket', MARKET_METHODS),
    deepseekAccount: inspect('deepseekAccount', []),
  };
}

// ------------------------------------------------------- GitHub releases --
//
// A plugin installed from a local tarball or a git working tree has no registry
// to ask, but its own package.json still names a repository. Many of those
// repositories publish releases, so the updater can follow the release tag and
// fetch the published tarball instead of showing "no source to pull".

/** `https://github.com/owner/repo[.git]`, `git+https://…`, `owner/repo` → coordinates. */
function githubRepoOf(manifest) {
  const repo = manifest && manifest.repository;
  const raw =
    typeof repo === 'string' ? repo : repo && typeof repo.url === 'string' ? repo.url : '';
  const match = String(raw).match(/github\.com[:/]+([^/]+)\/([^/#]+?)(?:\.git)?(?:#.*)?$/i);
  if (!match) return null;
  const owner = match[1];
  const name = match[2].replace(/\.git$/i, '');
  // Owner and repository become path segments of an API URL: reject anything that
  // is not a plain GitHub name instead of letting it alter that URL.
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  return { owner, repo: name };
}

/**
 * Latest release read from the public pages when the API quota is exhausted.
 * `releases/latest` redirects to `/releases/tag/<tag>` and the expanded-assets
 * fragment lists the downloadable files; neither counts against the API quota.
 */
async function latestGithubReleaseFromPage(owner, repo) {
  const headers = { 'user-agent': 'dsh-panel-updater' };
  const latest = await fetch(`https://github.com/${owner}/${repo}/releases/latest`, {
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
  const location = latest.headers.get('location') ?? '';
  const match = location.match(/\/releases\/tag\/([^/?#]+)/);
  if (!match) {
    // A repository with no releases redirects to /releases rather than a tag.
    if (latest.status === 302 || latest.status === 404) return { tag: null, assets: [] };
    throw new Error(`HTTP ${latest.status}`);
  }
  const rawTag = decodeURIComponent(match[1]);
  const tag = rawTag.replace(/^v/i, '');
  const assetsResponse = await fetch(
    `https://github.com/${owner}/${repo}/releases/expanded_assets/${encodeURIComponent(rawTag)}`,
    { headers, signal: AbortSignal.timeout(15000) },
  );
  if (!assetsResponse.ok) return { tag, assets: [] };
  const html = await assetsResponse.text();
  const assets = [];
  const pattern = /href="([^"]*\/releases\/download\/[^"]+)"/g;
  let found;
  while ((found = pattern.exec(html)) !== null) {
    const href = decodeURIComponent(found[1]);
    const name = href.split('/').pop()?.split('?')[0] ?? '';
    if (!name || !/\.(tgz|tar\.gz)$/i.test(name)) continue;
    const url = href.startsWith('http') ? href : `https://github.com${href}`;
    assets.push({ name, url, size: 0 });
  }
  return { tag, assets };
}

/** Latest release of one repository; cached because the anonymous API is rate-limited. */
const githubReleaseCache = new Map();
async function latestGithubRelease(owner, repo) {
  const key = `${owner}/${repo}`;
  const cached = githubReleaseCache.get(key);
  if (cached && Date.now() < cached.until) return cached;
  const entry = { at: Date.now(), until: Date.now() + 10 * 60 * 1000, tag: null, assets: [], error: null, status: 0 };
  try {
    let response = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/latest`, {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'dsh-panel-updater' },
          // A hung connection must not stall the whole check cycle.
          signal: AbortSignal.timeout(15000),
        });
        break;
      } catch (error) {
        if (attempt === 1) throw error;
        // A transient DNS/TLS hiccup should not turn into a warning row.
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
    }
    entry.status = response.status;
    if (response.status === 404) {
      // No releases published: a normal state, not a failure worth a warning.
      entry.until = Date.now() + 30 * 60 * 1000;
    } else if (response.status === 403 || response.status === 429) {
      // Anonymous API quota (60 requests an hour per address). The public release
      // page is not part of that quota, so read the tag and assets from it before
      // giving up on this repository.
      try {
        const page = await latestGithubReleaseFromPage(owner, repo);
        if (page.tag) {
          entry.tag = page.tag;
          entry.assets = page.assets;
          entry.status = 200;
        } else {
          entry.status = 404;
          entry.until = Date.now() + 30 * 60 * 1000;
        }
      } catch (error) {
        const reset = Number(response.headers.get('x-ratelimit-reset'));
        entry.until =
          Number.isFinite(reset) && reset > 0
            ? Math.max(Date.now() + 60 * 1000, reset * 1000 + 5000)
            : Date.now() + 10 * 60 * 1000;
        entry.error = messageOf(error);
      }
    } else if (!response.ok) {
      entry.error = `HTTP ${response.status}`;
    } else {
      const data = await response.json();
      const tag = String(data.tag_name ?? '').replace(/^v/i, '');
      if (tag) entry.tag = tag;
      if (Array.isArray(data.assets)) {
        entry.assets = data.assets
          .map((asset) => ({
            name: String(asset.name ?? ''),
            url: String(asset.browser_download_url ?? ''),
            size: Number(asset.size) || 0,
          }))
          .filter((asset) => asset.url);
      }
    }
  } catch (error) {
    entry.error = messageOf(error);
  }
  githubReleaseCache.set(key, entry);
  return entry;
}

/** Latest published version of one npm name straight from the registry; cached. */
const npmLatestCache = new Map();
async function npmLatestVersion(name) {
  const key = String(name ?? '');
  const cached = npmLatestCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached;
  const entry = { at: Date.now(), version: null, error: null };
  try {
    const slug = key.startsWith('@') ? key.replace('/', '%2F') : key;
    const response = await fetch(`https://registry.npmjs.org/${slug}/latest`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 404 && !response.ok) {
      entry.error = `HTTP ${response.status}`;
    } else if (response.ok) {
      const data = await response.json();
      const version = typeof data?.version === 'string' ? data.version : '';
      if (version) entry.version = version;
    }
  } catch (error) {
    entry.error = messageOf(error);
  }
  npmLatestCache.set(key, entry);
  return entry;
}

/** Release downloads must stay on GitHub over https — never fetch an arbitrary URL. */
export function trustedReleaseUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'github.com' || host.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

/**
 * Follow GitHub's asset redirects one hop at a time. `redirect: 'follow'` only
 * checked the final URL after the request had already been sent elsewhere.
 */
export async function fetchTrustedRelease(url, fetchImpl = fetch) {
  let currentUrl = String(url ?? '');
  for (let hop = 0; hop <= 5; hop += 1) {
    if (!trustedReleaseUrl(currentUrl)) {
      throw new Error('release download was redirected away from GitHub');
    }
    const response = await fetchImpl(currentUrl, {
      headers: { 'user-agent': 'dsh-panel-updater' },
      signal: AbortSignal.timeout(60000),
      redirect: 'manual',
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) throw new Error('release download redirect has no target');
    currentUrl = new URL(location, currentUrl).href;
    await response.body?.cancel().catch(() => {});
    if (hop === 5) throw new Error('release download redirected too many times');
  }
  throw new Error('release download redirected too many times');
}

/** The tarball of a release: prefer the one carrying the version, else any .tgz. */
function pickReleaseAsset(assets, tag) {
  const tarballs = (assets ?? []).filter(
    (asset) => /\.(tgz|tar\.gz)$/i.test(asset.name) && trustedReleaseUrl(asset.url),
  );
  if (tarballs.length === 0) return null;
  const version = String(tag ?? '').replace(/^v/i, '');
  return tarballs.find((asset) => asset.name.includes(version)) ?? tarballs[0];
}

/** Refuse an absurdly large release asset before downloading it into the temp dir. */
const MAX_RELEASE_BYTES = 80 * 1024 * 1024;

/**
 * One package-manager mutation at a time, across every entry point in this Host
 * module: manual actions, bulk upgrades, sync imports and background auto-updates.
 * Two installs running together can corrupt the profile's lockfile.
 */
let packagesBusy = false;
function beginPackages() {
  if (packagesBusy) return false;
  packagesBusy = true;
  return true;
}
function endPackages() {
  packagesBusy = false;
}

function safePathPart(value) {
  return String(value ?? '').replace(/[^a-z0-9._-]/gi, '_');
}

/**
 * Fetch a published GitHub release tarball into the updater's own download
 * directory and hand it to the plugin manager. Shared by background updates,
 * single upgrades and bulk upgrades so limits and failure handling stay equal.
 * The caller must own the package lock while this runs.
 * @returns the release tag and the raw plugin-manager result.
 */
async function installGithubRelease(manager, name, owner, repo) {
  const latest = await latestGithubRelease(owner, repo);
  if (!latest.tag) throw new Error(latest.error || 'no GitHub release found');
  const asset = pickReleaseAsset(latest.assets, latest.tag);
  if (!asset) throw new Error('release has no .tgz asset');
  if (!trustedReleaseUrl(asset.url)) throw new Error('release asset URL is not hosted by GitHub');
  if (Number(asset.size) > MAX_RELEASE_BYTES) {
    throw new Error(`release asset is too large (${asset.size} bytes)`);
  }
  const file = join(
    releaseDownloadDir(),
    `dsh-updater-${safePathPart(name)}-${safePathPart(latest.tag)}.tgz`,
  );
  const response = await fetchTrustedRelease(asset.url);
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  if (response.url && !trustedReleaseUrl(response.url)) {
    throw new Error('release download was redirected away from GitHub');
  }
  const declared = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > MAX_RELEASE_BYTES) {
    throw new Error('release asset is too large');
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_RELEASE_BYTES) throw new Error('release asset is too large');
  writeFileSync(file, bytes);
  let done;
  try {
    done = await manager.installBundle(`file:${file}`);
  } finally {
    try {
      pruneReleaseDownloads(file);
    } catch {
      /* cleanup must never turn a successful install into a failure */
    }
  }
  return { tag: latest.tag, done };
}

const MAX_RELEASE_DOWNLOAD_FILES = 8;
const MAX_RELEASE_DOWNLOAD_BYTES = MAX_RELEASE_BYTES * 4;
const MAX_RELEASE_DOWNLOAD_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const CHECKPOINT_DIR = 'dsh-updater-checkpoints';

function releaseDownloadName(spec) {
  const text = String(spec ?? '');
  if (!/^file:/i.test(text)) return null;
  const leaf = text.replace(/[?#].*$/, '').split(/[\\/]/).pop();
  return leaf && /^dsh-updater-.*\.tgz$/i.test(leaf) ? leaf : null;
}

/**
 * Drop stale download copies while preserving every archive still referenced
 * by the profile or a live restore point. Deleting a referenced file would
 * break a later package-manager install; retention here is best-effort only.
 */
function pruneReleaseDownloads(keepFile = null) {
  const dir = releaseDownloadDir();
  const protectedNames = new Set();
  if (keepFile) {
    const keep = String(keepFile).split(/[\\/]/).pop();
    if (keep) protectedNames.add(keep);
  }
  const addSpec = (spec) => {
    const name = releaseDownloadName(spec);
    if (name) protectedNames.add(name);
  };
  try {
    const manifest = JSON.parse(readFileSync(join(profileRoot(), 'package.json'), 'utf8'));
    for (const section of [manifest?.dependencies, manifest?.optionalDependencies, manifest?.devDependencies]) {
      if (!section || typeof section !== 'object') continue;
      for (const spec of Object.values(section)) addSpec(spec);
    }
  } catch {
    /* a missing or malformed profile manifest must not block cleanup */
  }
  try {
    const root = join(profileRoot(), CHECKPOINT_DIR);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const meta = JSON.parse(readFileSync(join(root, entry.name, 'checkpoint.json'), 'utf8'));
        addSpec(meta?.sourceSpec);
      } catch {
        /* ignore partial checkpoints */
      }
    }
  } catch {
    /* no checkpoint directory yet */
  }
  let entries = [];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^dsh-updater-.*\.tgz$/i.test(entry.name)) continue;
      const info = statSync(join(dir, entry.name), { throwIfNoEntry: false });
      if (info?.isFile()) entries.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs, removed: false });
    }
  } catch {
    return [];
  }
  const now = Date.now();
  for (const entry of entries) {
    if (protectedNames.has(entry.name)) continue;
    if (now - entry.mtimeMs <= MAX_RELEASE_DOWNLOAD_AGE_MS) continue;
    try {
      unlinkSync(join(dir, entry.name));
      entry.removed = true;
    } catch {
      /* keep going; another entry may still be removable */
    }
  }
  entries = entries.filter((entry) => !entry.removed);
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let count = entries.length;
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of entries) {
    if (count <= MAX_RELEASE_DOWNLOAD_FILES && total <= MAX_RELEASE_DOWNLOAD_BYTES) break;
    if (protectedNames.has(entry.name)) continue;
    try {
      unlinkSync(join(dir, entry.name));
      entry.removed = true;
      count -= 1;
      total -= entry.size;
    } catch {
      /* leave it for a later attempt */
    }
  }
  return entries.filter((entry) => !entry.removed).map((entry) => entry.name);
}

// ---------------------------------------------------------------- settings --

/** Background-check preferences, owned by this plugin and editable in its panel. */
const DEFAULT_SETTINGS = {
  autoCheck: true,
  autoUpdate: true,
  checkOnStartup: true,
  intervalMinutes: 120,
  /** `stage:target` keys the user chose to stop seeing. */
  ignored: [],
  /** Versions the user explicitly kept back, as `package@version`. */
  ignoredVersions: [],
  /** Unverifiable plugin states the user chose to silence, as `package@installed`. */
  ignoredChecks: [],
};

/** One ignore key: the stage plus the object it was reported against. */
function ignoreKey(stage, target) {
  return `${String(stage ?? '')}:${String(target ?? '')}`;
}

/** Row notes that mean "there was no source version to compare", not "there is no update". */
const UNVERIFIED_NOTES = new Set(['not-updatable', 'not-found', 'no-compatible-version', 'github-rate-limited', 'api-unavailable']);

/** Keep the ignore list bounded and string-only; a bad file must not break settings. */
function normalizeIgnored(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of value) {
    const key = typeof entry === 'string' ? entry.trim().slice(0, 300) : '';
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
    if (out.length >= 200) break;
  }
  return out;
}

/** The running profile directory, without depending on shell-only variables. */
function profileRoot() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR;
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'profiles', process.env.DSH_PROFILE || 'desktop');
}

/**
 * Where release tarballs are kept. The profile's package.json records the path
 * it installed from, so this must outlive %TEMP% — otherwise a later pnpm install
 * would meet a dependency whose file disappeared.
 */
function releaseDownloadDir() {
  const dir = join(profileRoot(), 'dsh-updater-downloads');
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* the write below reports the real error */
  }
  return dir;
}

/** Where the user's settings live: beside the profile, not inside the package. */
function settingsFile() {
  return join(profileRoot(), 'dsh-updater.settings.json');
}

/** Clamp one interval to something a background timer can live with. */
function clampInterval(value) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_SETTINGS.intervalMinutes;
  return Math.min(24 * 60, Math.max(5, Math.round(minutes)));
}

/** Normalize whatever is on disk into the exact shape the panel renders. */
function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    autoCheck: source.autoCheck !== false,
    autoUpdate: source.autoUpdate !== false,
    checkOnStartup: source.checkOnStartup !== false,
    intervalMinutes: clampInterval(source.intervalMinutes ?? DEFAULT_SETTINGS.intervalMinutes),
    ignored: normalizeIgnored(source.ignored),
    ignoredVersions: normalizeIgnored(source.ignoredVersions),
    ignoredChecks: normalizeIgnored(source.ignoredChecks),
  };
}

let cachedSettings = null;

/** Read the saved settings once, then serve the cache. */
function readSettings() {
  if (cachedSettings) return cachedSettings;
  let stored = null;
  try {
    stored = JSON.parse(readFileSync(settingsFile(), 'utf8'));
  } catch {
    stored = null;
  }
  cachedSettings = normalizeSettings(stored);
  return cachedSettings;
}

/** Merge a patch into the saved settings and return the result. */
function writeSettings(patch) {
  const next = normalizeSettings({ ...readSettings(), ...(patch ?? {}) });
  const file = settingsFile();
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    renameSync(temporary, file);
    cachedSettings = next;
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* temp file may not exist */ }
    throw new Error(`设置保存失败：${messageOf(error)}`);
  }
  return next;
}

// ------------------------------------------------------- update history --

/**
 * A short local audit of updates this panel actually applied. It deliberately
 * stores only package names and versions, never tarball URLs or credentials.
 * Registry and npm-alias entries can be rolled back by asking the plugin
 * manager for the previous version; local release assets cannot (the old
 * tarball is not retained here), and are recorded as audit entries only.
 */
function updateHistoryFile() {
  return join(profileRoot(), 'dsh-updater-history.json');
}

function readUpdateHistory() {
  const raw = readJsonWithBackup(updateHistoryFile());
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({
      id: typeof entry.id === 'string' ? entry.id.slice(0, 100) : '',
      name: typeof entry.name === 'string' ? entry.name.slice(0, 220) : '',
      from: typeof entry.from === 'string' ? entry.from.slice(0, 80) : '',
      to: typeof entry.to === 'string' ? entry.to.slice(0, 80) : '',
      at: Number.isFinite(entry.at) ? entry.at : 0,
      kind: ['registry', 'alias', 'release', 'rollback', 'restore'].includes(entry.kind) ? entry.kind : 'registry',
      application: typeof entry.application === 'string' ? entry.application.slice(0, 80) : null,
      rollbackable: entry.rollbackable === true,
      rolledBackAt: Number.isFinite(entry.rolledBackAt) ? entry.rolledBackAt : null,
      checkpointId: typeof entry.checkpointId === 'string' && /^[a-z0-9-]{6,64}$/i.test(entry.checkpointId) ? entry.checkpointId : null,
    }))
    .filter(
      (entry) =>
        entry.id &&
        entry.name &&
        entry.from &&
        entry.to &&
        (entry.kind === 'restore' || entry.from !== entry.to),
    )
    .slice(0, 100);
}

function writeUpdateHistory(entries) {
  try {
    writeTextAtomic(updateHistoryFile(), `${JSON.stringify(entries.slice(0, 100), null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Record one applied update and return its audit entry (or null if not savable). */
function recordUpdateHistory({ name, from, to, sourceSpec, release, application, checkpointId = null }) {
  if (!name || !from || !to || from === to) return null;
  const kind = release ? 'release' : aliasTarget(sourceSpec) && aliasTarget(sourceSpec).name !== name ? 'alias' : 'registry';
  const now = Date.now();
  const entry = {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    from,
    to,
    at: now,
    kind,
    application: application ?? null,
    rollbackable: kind === 'registry' || kind === 'alias',
    rolledBackAt: null,
    checkpointId,
  };
  const entries = readUpdateHistory();
  entries.unshift(entry);
  return writeUpdateHistory(entries) ? entry : null;
}

/** A rollback is offered only while the installed version still equals `to`. */
function rollbackFor(entries, name, installed) {
  const hit = entries.find(
    (entry) => entry.name === name && entry.to === installed && entry.rollbackable && !entry.rolledBackAt,
  );
  return hit ? { from: hit.from, to: hit.to, at: hit.at, kind: hit.kind } : null;
}

// ------------------------------------------------------- restore points --

/** The restore-point kind is the mutation kind, not merely the display badge. */
function checkpointKind(bundle, release = false) {
  if (release) return 'release';
  const source = String(bundle?.source ?? '');
  const alias = aliasTarget(source);
  if (alias?.name) return alias.name !== bundle.name ? 'alias' : 'registry';
  // Use an allowlist for npm installs. A copied folder or arbitrary URL is not
  // something the package manager can reconcile with its lockfile: never copy
  // a dev checkout as if it were a package, and never overwrite its source.
  const npmLike =
    bundle?.update !== 'git' &&
    (Boolean(npmArchiveSource(bundle)) ||
      source.startsWith(`npm:${bundle.name}@`) ||
      source.startsWith(`${bundle.name}@`) ||
      (source === '' && bundle?.update === 'registry'));
  if (!npmLike) {
    throw new Error('本地目录、Git 和普通 URL 安装不支持恢复点；只有 registry、npm 别名包和 Release 归档包可以保存与还原');
  }
  return 'registry';
}

/** Create a recoverable snapshot before touching an installed bundle. */
async function makeCheckpoint(bundle, to, action = 'update', release = false, protectIds = []) {
  return createCheckpoint({
    profileDir: profileRoot(),
    name: bundle.name,
    expectedFrom: bundle.version,
    to,
    action,
    kind: checkpointKind(bundle, release),
    sourceSpec: bundle.source,
    protectIds,
  });
}

async function restorePointsFor(name) {
  return (await listCheckpoints(profileRoot(), { name })).map(checkpointSummary);
}

/**
 * Put a restore point back. Prefer the Host's package manager (so its lockfile,
 * dependency links and live module graph stay coherent); verify what it really
 * installed, then fall back to the verified local file snapshot. The physical
 * fallback is explicitly restart-required because it cannot rebuild live fibers.
 */
async function restorePoint(manager, name, checkpoint, bundle = null) {
  try {
    await verifyCheckpoint(profileRoot(), checkpoint.id);
  } catch (error) {
    await setCheckpointStatus(profileRoot(), checkpoint.id, 'needs-recovery').catch(() => {});
    return {
      ok: false,
      id: checkpoint.id,
      name,
      version: checkpoint.from,
      mode: 'failed',
      error: `${messageOf(error)}；未改动当前安装`,
      restartRequired: false,
    };
  }
  const current = await installedVersionOnDisk(profileRoot(), name);
  const packageAlreadyExact =
    current === checkpoint.from &&
    (await installedMatchesCheckpoint(profileRoot(), name, checkpoint.id).catch(() => false));
  const declarationsAlreadyExact = packageAlreadyExact
    ? await declarationsMatchCheckpoint(profileRoot(), checkpoint.id).catch(() => false)
    : false;
  const alreadyExact =
    packageAlreadyExact &&
    declarationsAlreadyExact &&
    checkpoint.status !== 'needs-recovery';
  if (alreadyExact) {
    const at = Date.now();
    let statusWarning = null;
    if (checkpoint.status !== 'restored') {
      try {
        await setCheckpointStatus(profileRoot(), checkpoint.id, 'restored', { restoredAt: at });
      } catch (error) {
        statusWarning = `已确认当前安装与恢复点一致，但恢复点状态写回失败：${messageOf(error)}`;
      }
    }
    return {
      ok: true,
      id: checkpoint.id,
      name,
      version: checkpoint.from,
      mode: 'already-present',
      alreadyPresent: true,
      restartRequired: false,
      ...(statusWarning ? { warning: statusWarning } : {}),
    };
  }
  // The package itself may already be the right bytes while an interrupted
  // install left a declaration file modified. Restore the verified snapshot
  // (including declarations) instead of reporting "already present".
  if (packageAlreadyExact && !declarationsAlreadyExact) {
    try {
      const restored = await restoreCheckpointFiles(profileRoot(), checkpoint.id);
      return {
        ...restored,
        mode: 'verified-files',
        restartRequired: true,
      };
    } catch (error) {
      await setCheckpointStatus(profileRoot(), checkpoint.id, 'needs-recovery').catch(() => {});
      return {
        ok: false,
        id: checkpoint.id,
        name,
        version: checkpoint.from,
        mode: 'failed',
        error: `恢复点声明文件还原失败：${messageOf(error)}`,
        restartRequired: true,
      };
    }
  }
  let managerFailure = null;
  if (manager && (checkpoint.kind === 'registry' || checkpoint.kind === 'alias')) {
    const alias = aliasTarget(checkpoint.sourceSpec);
    const lookupName = alias?.name || name;
    const spec =
      checkpoint.kind === 'alias' && alias?.name && alias.name !== name
        ? `${name}@npm:${alias.name}@${checkpoint.from}`
        : `${lookupName}@${checkpoint.from}`;
    try {
      const working = bundle || { name, version: current, source: checkpoint.sourceSpec };
      const outcome = await reinstallBundleVersion(manager, name, working, spec);
      const change = outcome?.result ?? {};
      if (changeFailed(change)) {
        managerFailure = changeFailureText(change, '宿主恢复失败');
      }
    } catch (error) {
      managerFailure = messageOf(error);
    }
  } else if (manager && checkpoint.kind === 'release' && checkpoint.sourceSpec) {
    try {
      const removal = await manager.removeBundle(name);
      if (removal && (removal.application === 'failed' || removal.application === 'cancelled' || removal.error)) {
        managerFailure = changeFailureText(removal, '无法移除未完成的版本');
      } else {
        const installed = await manager.installBundle(checkpoint.sourceSpec);
        if (installed && (installed.application === 'failed' || installed.application === 'cancelled' || installed.error)) {
          managerFailure = changeFailureText(installed, '无法重新安装恢复包');
        }
      }
    } catch (error) {
      managerFailure = messageOf(error);
    }
  }
  const verified = await installedVersionOnDisk(profileRoot(), name);
  if (verified === checkpoint.from) {
    // A manager can report success (and even write the requested version
    // string) while the package tree is partial or corrupted. Only call this
    // restored when the installed files match the verified snapshot.
    const exact = await installedMatchesCheckpoint(profileRoot(), name, checkpoint.id).catch(() => false);
    const declarationsExact = exact
      ? await declarationsMatchCheckpoint(profileRoot(), checkpoint.id).catch(() => false)
      : false;
    if (exact && declarationsExact) {
      const at = Date.now();
      let statusWarning = null;
      try {
        await setCheckpointStatus(profileRoot(), checkpoint.id, 'restored', { restoredAt: at });
      } catch (error) {
        statusWarning = `宿主已恢复安装与声明，但恢复点状态写回失败：${messageOf(error)}`;
      }
      return {
        ok: true,
        id: checkpoint.id,
        name,
        version: checkpoint.from,
        mode: 'package-manager',
        restartRequired: checkpoint.kind === 'release',
        application: 'applied',
        ...(statusWarning ? { warning: statusWarning } : {}),
      };
    }
    if (exact && !declarationsExact) {
      managerFailure = managerFailure
        ? `${managerFailure}；宿主写入了 ${name}@${checkpoint.from}，但配置声明与恢复点不一致`
        : `宿主写入了 ${name}@${checkpoint.from}，但配置声明与恢复点不一致`;
    } else {
      managerFailure = managerFailure
      ? `${managerFailure}；宿主写入了 ${name}@${checkpoint.from}，但文件摘要与恢复点不一致`
      : `宿主写入了 ${name}@${checkpoint.from}，但文件摘要与恢复点不一致`;
    }
  }
  try {
    const restored = await restoreCheckpointFiles(profileRoot(), checkpoint.id);
    return {
      ...restored,
      mode: 'verified-files',
      restartRequired: true,
      ...(managerFailure ? { warning: managerFailure } : {}),
    };
  } catch (error) {
    await setCheckpointStatus(profileRoot(), checkpoint.id, 'needs-recovery').catch(() => {});
    return {
      ok: false,
      id: checkpoint.id,
      name,
      version: checkpoint.from,
      mode: 'failed',
      error: `${managerFailure ? `包管理器恢复失败：${managerFailure}；` : ''}恢复点文件还原也失败：${messageOf(error)}`,
      restartRequired: true,
    };
  }
}

// --------------------------------------------------- self-update hand-off --

/**
 * A registry-installed updater replaces itself through the Host's HMR path.
 * Its old module can therefore stop receiving UI updates before the install
 * promise settles. Persist the attempt so the reloaded instance can confirm
 * success (or explain a restored, failed install) exactly once. This file
 * carries only versions, a phase, and a diagnostic — never a token or path.
 */
function selfUpdateStateFile() {
  return join(profileRoot(), 'dsh-updater-self-update.json');
}

function writeSelfUpdateState(state) {
  const phase = ['pending', 'succeeded', 'failed'].includes(state?.phase) ? state.phase : 'failed';
  const clean = {
    from: String(state?.from ?? '').slice(0, 80),
    to: String(state?.to ?? '').slice(0, 80),
    at: Number.isFinite(state?.at) ? state.at : Date.now(),
    phase,
    application: typeof state?.application === 'string' ? state.application.slice(0, 80) : null,
    error: typeof state?.error === 'string' && state.error ? state.error.slice(0, MAX_DETAIL) : null,
    consumed: state?.consumed === true,
  };
  try {
    writeTextAtomic(selfUpdateStateFile(), `${JSON.stringify(clean, null, 2)}\n`);
  } catch {
    /* the update itself can still succeed if the profile is read-only */
  }
  return clean;
}

/** Forget a pending hand-off when the HMR attempt was never actually started. */
function clearSelfUpdateState() {
  for (const file of [selfUpdateStateFile(), `${selfUpdateStateFile()}.bak`]) {
    try {
      unlinkSync(file);
    } catch {
      /* an absent hand-off is already the desired state */
    }
  }
}

/** Read the persisted hand-off without changing it. */
function readSelfUpdateState() {
  const stored = readJsonWithBackup(selfUpdateStateFile());
  if (
    !stored ||
    typeof stored !== 'object' ||
    !['pending', 'succeeded', 'failed'].includes(stored.phase) ||
    typeof stored.from !== 'string' ||
    typeof stored.to !== 'string'
  ) {
    return null;
  }
  return {
    from: stored.from,
    to: stored.to,
    at: Number.isFinite(stored.at) ? stored.at : 0,
    phase: stored.phase,
    application: typeof stored.application === 'string' ? stored.application : null,
    error: typeof stored.error === 'string' ? stored.error : null,
    consumed: stored.consumed === true,
  };
}

/** Read an unread hand-off once, then mark it read for this and later reloads. */
function consumeSelfUpdateState() {
  const stored = readSelfUpdateState();
  if (!stored || stored.consumed) return null;
  writeSelfUpdateState({ ...stored, consumed: true });
  return { ...stored, consumed: true };
}

/** A consumed failure/interruption still describes the last real attempt until a retry succeeds. */
function lastSelfUpdateFailure() {
  const stored = readSelfUpdateState();
  return stored && ['failed', 'pending'].includes(stored.phase) ? stored : null;
}

// ------------------------------------------------------------ health checks --

/** Peer packages the Harness always provides; never reported as missing. */
const PROVIDED_PEERS = new Set(['react', 'react-dom', 'node', 'dsh', 'cordis']);

/**
 * Inspect one package's declared requirements.
 * Only `peerDependencies` are inspected: regular dependencies are pnpm's
 * business, and every `@deepseek-ai/*` peer ships with the installation.
 * `peerDependenciesMeta.optional` decides whether a gap is a problem or a note:
 * an optional peer that is absent only disables the feature that needs it.
 */
function checkDependencies(name, manifest) {
  if (!manifest) return { declared: [], missing: [], optionalMissing: [], installable: [], dsh: null };
  const peers =
    manifest.peerDependencies && typeof manifest.peerDependencies === 'object'
      ? manifest.peerDependencies
      : {};
  const meta =
    manifest.peerDependenciesMeta && typeof manifest.peerDependenciesMeta === 'object'
      ? manifest.peerDependenciesMeta
      : {};
  const declared = [];
  const missing = [];
  const optionalMissing = [];
  for (const dep of Object.keys(peers)) {
    const optional = Boolean(meta[dep] && meta[dep].optional);
    declared.push({ name: dep, range: String(peers[dep]), optional });
    if (PROVIDED_PEERS.has(dep)) continue;
    if (dep.startsWith('@deepseek-ai/')) continue;
    if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(dep)) continue;
    if (readManifest(dep)) continue;
    if (optional) optionalMissing.push(dep);
    else missing.push(dep);
  }
  // Current DSH releases read engines.dsh (and ignore peers when it is set).
  // Keep the old locations only as fallbacks for older manifests.
  const dsh =
    (manifest.engines && typeof manifest.engines.dsh === 'string' ? manifest.engines.dsh : null) ??
    (manifest.dsh && manifest.dsh.engines && typeof manifest.dsh.engines.dsh === 'string'
      ? manifest.dsh.engines.dsh
      : null) ??
    (peers['@deepseek-ai/dsh'] ? String(peers['@deepseek-ai/dsh']) : null);
  return { declared, missing, optionalMissing, installable: [], dsh };
}

/** Which group a row belongs to in the panel. */
function categorize(bundle) {
  const raw = String(bundle.source ?? '');
  if (/^(file|link):/i.test(raw)) return 'local';
  if (bundle.update === 'git' || /^git(\+|@|:)/i.test(raw)) return 'git';
  return 'registry';
}

/** Map every Loader entry of a bundle to its live fiber state. */
function runtimeHealth(bundle, entries) {
  const rows = Array.isArray(bundle.rows) ? bundle.rows : [];
  const live = rows.map((row) => {
    const found = row.entryId ? entries.get(String(row.entryId)) ?? null : null;
    return {
      entryId: row.entryId ?? null,
      moduleName: row.moduleName ?? null,
      phase: found ? found.fiberPhase ?? null : null,
      enabled: found ? found.enabled !== false : null,
      diagnostic: found && found.diagnostic ? String(found.diagnostic).slice(0, 400) : null,
    };
  });
  const failed = live.filter((item) => item.phase === 'failed' || Boolean(item.diagnostic)).length;
  return { rows: live, failed, total: live.length };
}

/**
 * Read every configured market index and index the entries by package name.
 * An index that fails to load is reported in `sources` and in `errors`, then
 * skipped — one broken source must not stop the registry check, and it cannot
 * stop updating either, so it is a warning rather than an error.
 */
/** Last successfully read document per index URL, so one timeout cannot blank it. */
const sourceCache = new Map();

async function readSources(market) {
  const entries = new Map();
  const merge = (source) => {
    for (const [name, value] of source) {
      const known = entries.get(name);
      if (known && compareVersions(value.version, known.version) !== -1) continue;
      entries.set(name, value);
    }
  };
  let indexes = [];
  try {
    const listed = market.listIndexes();
    if (!Array.isArray(listed)) throw new Error('pluginMarket.listIndexes() did not return an array');
    indexes = listed.filter((index) => index && typeof index.url === 'string');
  } catch (error) {
    pushError('source-list', null, error, null, {
      severity: 'warning',
      hint: '插件版本仍按 npm 源核对，更新不受影响。',
    });
    return { entries, indexes: [] };
  }
  for (const index of indexes) {
    const cached = sourceCache.get(index.url) ?? null;
    const row = {
      url: index.url,
      title: index.title ?? null,
      error: null,
      entries: 0,
      reachable: false,
      attempts: 0,
      stale: false,
      fetchedAt: cached ? cached.at : null,
    };
    report.sources.push(row);
    // The cached `index.error` is only the previous read's verdict: always try
    // again, otherwise a recovered source could never clear its own warning.
    let offset = 0;
    try {
      const fetched = new Map();
      let count = 0;
      for (let page = 0; page < 20; page += 1) {
        // The first page decides whether the source is alive at all, so it is the
        // one worth retrying; later pages reuse the cached document.
        let result = null;
        let failure = null;
        for (let attempt = 0; attempt < (page === 0 ? SOURCE_ATTEMPTS : 1); attempt += 1) {
          row.attempts = attempt + 1;
          try {
            result = await market.search(index.url, {
              sort: { kind: 'published', direction: 'desc' },
              offset,
              limit: MARKET_PAGE_LIMIT,
              // The first page re-reads the document and refreshes the cache;
              // later pages must hit that cache instead of re-downloading it.
              refresh: page === 0,
            });
            failure = null;
            break;
          } catch (error) {
            failure = error;
            if (attempt + 1 < SOURCE_ATTEMPTS) {
              await new Promise((resolve) => setTimeout(resolve, SOURCE_RETRY_BACKOFF_MS * (attempt + 1)));
            }
          }
        }
        if (!result) throw failure;
        for (const entry of result.entries) {
          count += 1;
          const offered = entry.defaultVersion ?? entry.versions?.[0]?.version;
          if (!offered) continue;
          const known = fetched.get(entry.name);
          if (known && compareVersions(offered, known.version) !== 1) continue;
          fetched.set(entry.name, {
            url: index.url,
            version: offered,
            status: entry.installation?.status ?? null,
            homepage: typeof entry.homepage === 'string' ? entry.homepage : null,
            repository: entry.repository ?? null,
            author: typeof entry.author === 'string' ? entry.author : null,
            installSpec: (() => {
              const match = (entry.versions ?? []).find((version) => version.version === offered);
              return match && match.install && match.install.spec ? match.install.spec : null;
            })(),
          });
        }
        if (result.nextOffset === null || result.nextOffset === undefined) break;
        offset = result.nextOffset;
      }
      sourceCache.set(index.url, { at: Date.now(), entries: fetched });
      merge(fetched);
      row.reachable = true;
      row.entries = count;
      row.fetchedAt = Date.now();
    } catch (error) {
      if (cached) {
        // This index is known to answer sometimes; a timeout must not blank the
        // panel or raise a warning while a good document is still usable.
        merge(cached.entries);
        row.reachable = true;
        row.stale = true;
        row.entries = cached.entries.size;
        row.error = messageOf(error);
        row.fetchedAt = cached.at;
      } else {
        row.error = messageOf(error);
        pushError('source-search', index.url, error, null, {
          severity: 'warning',
          hint:
            '插件版本仍按 npm 源核对，更新不受影响。可以点「重试源」单独重读，或到下面管理插件源。',
        });
      }
    }
  }
  return { entries, indexes };
}

/**
 * One registry lookup with a hard timeout and a single retry.
 * A source that stalls must not hold the whole cycle, and one transient network
 * hiccup should not raise a red problem the user cannot act on.
 * @param manager - the plugin manager service.
 * @param name - installed profile dependency name.
 */
async function listVersionsBounded(manager, name) {
  let failure = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const list = await manager.listVersions(
        name,
        undefined,
        AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      );
      if (list?.status === 'refused' && list.problem === 'network' && attempt === 0) {
        failure = list;
      } else {
        return list;
      }
    } catch (error) {
      failure = error;
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 700));
  }
  if (failure instanceof Error) throw failure;
  return failure;
}

/** Choose the version to install from one `listVersions` answer. */
function pickRegistryVersion(list) {
  if (!list || list.status !== 'listed') return { version: null, problem: list?.problem ?? null };
  // An empty list is the normal "already newest" answer, not a problem.
  if (!Array.isArray(list.versions) || list.versions.length === 0) {
    return { version: null, problem: null };
  }
  const usable = list.versions.filter((item) => item.bundle !== false && !item.incompatible);
  const stable = usable.filter((item) => !item.prerelease);
  const chosen = stable[0] ?? usable[0];
  return { version: chosen?.version ?? null, problem: chosen ? null : 'no-compatible-version' };
}

/**
 * Whether an installed bundle can be moved to another published npm version.
 * Registry and npm-alias installs are resolved from npm; local links, Git
 * checkouts and downloaded release archives do not have a registry history.
 */
function rollbackSourceInfo(bundle) {
  const name = String(bundle?.name ?? '');
  const source = String(bundle?.source ?? '');
  if (npmArchiveSource(bundle)) return { kind: 'registry', lookupName: name };
  if (!name || bundle?.update === 'git' || /^(file|link|workspace|portal|git):/i.test(source) || /^(https?:\/\/|github:)/i.test(source)) {
    return null;
  }
  const alias = aliasTarget(source);
  if (alias && alias.name && alias.name !== name) {
    return { kind: 'alias', lookupName: alias.name };
  }
  return { kind: 'registry', lookupName: name };
}

/**
 * All published versions strictly older than the installed one, newest first.
 * Keep incompatible releases in the list so the picker can explain why they
 * cannot be installed; the rollback handler validates again before installing.
 */
function rollbackCandidates(list, current) {
  if (!list || list.status !== 'listed') {
    return { ok: false, error: list?.reason || list?.problem || 'registry did not return a version list' };
  }
  const seen = new Set();
  const versions = [];
  for (const item of Array.isArray(list.versions) ? list.versions : []) {
    const version = typeof item?.version === 'string' ? item.version.trim() : '';
    if (!version || seen.has(version)) continue;
    seen.add(version);
    const order = compareVersions(version, current);
    if (order === null || order >= 0) continue;
    const parsed = parseVersion(version);
    versions.push({
      version,
      prerelease: item.prerelease === true || Boolean(parsed && parsed.pre.length > 0),
      compatible: item.bundle !== false && !item.incompatible,
      reason: item.bundle === false ? 'not-bundle' : item.incompatible ? 'incompatible-host' : null,
    });
  }
  versions.sort((a, b) => (compareVersions(b.version, a.version) ?? 0) || a.version.localeCompare(b.version));
  return { ok: true, versions, total: versions.length };
}

/**
 * Read every published release from the npm registry, not the plugin manager's
 * `listVersions`: that API deliberately returns only newer releases (capped at
 * 20), so it can neither populate a rollback picker nor validate an older target.
 * The full manifest is needed because npm's abbreviated install metadata omits
 * the custom `dsh.bundle` declaration. Engine/peer compatibility is enforced by
 * the plugin manager at install time; here we only rule out packages that do
 * not declare a DSH bundle at all.
 */
async function publishedRollbackCandidates(name, current) {
  const target = String(name ?? '');
  if (!target) return { ok: false, error: '包名为空' };
  const path = target.startsWith('@')
    ? `@${encodeURIComponent(target.slice(1))}`
    : encodeURIComponent(target);
  let response;
  try {
    response = await fetch(`https://registry.npmjs.org/${path}`, {
      headers: { accept: 'application/json', 'user-agent': 'dsh-panel-updater' },
      signal: AbortSignal.timeout(20_000),
      redirect: 'follow',
    });
  } catch (error) {
    return { ok: false, error: `无法连接 npm：${messageOf(error)}` };
  }
  if (!response.ok) return { ok: false, error: `npm 返回 HTTP ${response.status}` };
  let document;
  try {
    document = await response.json();
  } catch (error) {
    return { ok: false, error: `npm 返回了无法解析的数据：${messageOf(error)}` };
  }
  const records = document && typeof document === 'object' ? document.versions : null;
  if (!records || typeof records !== 'object' || Array.isArray(records)) {
    return { ok: false, error: 'npm 没有返回这个包的版本列表' };
  }
  const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const items = [];
  for (const [version, manifest] of Object.entries(records)) {
    if (!isRecord(manifest)) continue;
    const dsh = isRecord(manifest.dsh) ? manifest.dsh : null;
    items.push({ version, bundle: Boolean(dsh && isRecord(dsh.bundle)) });
  }
  return rollbackCandidates({ status: 'listed', versions: items }, current);
}

/** Cache of "name@version" to the DSH range that release declares. */
const hostRequirementCache = new Map();

/**
 * Read what DSH range one published release declares.
 *
 * A plugin can be skipped because its release targets a newer host; telling the
 * user only "needs a newer DSH" hides the one fact they need — which version.
 * The declaration lives in the published manifest, so it is read once per
 * name@version and cached; any failure just means the generic wording is used.
 *
 * @returns the declared range, or null when the manifest does not say.
 */
async function requiredHostRange(name, version) {
  const target = String(name ?? '');
  const release = String(version ?? '');
  if (!target || !release) return null;
  const key = `${target}@${release}`;
  if (hostRequirementCache.has(key)) return hostRequirementCache.get(key);
  let range = null;
  try {
    const registryName = target.startsWith('@') ? target.replace('/', '%2F') : target;
    const response = await fetch(
      `https://registry.npmjs.org/${registryName}/${encodeURIComponent(release)}`,
      { signal: AbortSignal.timeout(6000) },
    );
    if (response.ok) {
      const meta = await response.json();
      const declared =
        meta?.engines?.dsh ??
        meta?.dsh?.engines?.dsh ??
        meta?.dsh?.compatibility?.dsh ??
        (meta?.peerDependencies ?? {})['@deepseek-ai/dsh'] ??
        null;
      if (typeof declared === 'string' && declared.trim()) range = declared.trim();
    }
  } catch {
    range = null;
  }
  hostRequirementCache.set(key, range);
  return range;
}

/**
 * A Host compatibility refusal is a durable "blocked by host" state, not a
 * failed install: it must never trigger rollback or be retried every cycle.
 * Shared by the background check, manual upgrade, release upgrade and batch.
 */
async function applyIncompatibleUpdate(row, result, target) {
  if (!row) return false;
  const change = result?.result ?? {};
  const packageResult = change.packageResult;
  const errorText = `${change.error?.code ?? ''} ${change.error?.diagnostic ?? ''} ${change.error?.message ?? ''}`;
  if (!/incompatible/i.test(errorText)) return false;
  // The Host's own verdict carries the unmet range and running version.
  const conflict = Array.isArray(change.error?.incompatible) ? change.error.incompatible[0] : null;
  const requirements = conflict?.requirements ?? {};
  const declared = requirements['engines.dsh'] ?? requirements['peerDependencies'] ?? null;
  const hostRuntime = conflict?.runtimeVersion ?? null;
  row.status = 'skipped';
  row.note = 'incompatible-host';
  row.requiresHost = declared ?? (await requiredHostRange(target, row.to));
  row.hostVersion = hostRuntime;
  blockedVersions.set(target, {
    version: row.to ?? null,
    requiresHost: row.requiresHost ?? null,
    hostVersion: row.hostVersion ?? null,
  });
  const range = row.requiresHost;
  pushError(
    'update',
    target,
    range
      ? `${row.to ?? '新版本'} 要求 DSH ${range}${hostRuntime ? `，当前 ${hostRuntime}` : ''}，已跳过升级`
      : `${row.to ?? '新版本'} 要求更高版本的 DSH，当前宿主不满足，已跳过`,
    packageResult?.output,
    {
      severity: 'warning',
      hint: range
        ? `这个版本需要 DSH ${range}（可能尚未标记为 latest 的预发布版本）。升级 DSH 后重新检查，升级按钮会自动恢复。`
        : '升级 DSH 后重新检查，升级按钮会自动恢复。',
    },
  );
  return true;
}

/** Map one `updateBundle` result onto a report row. */
async function applyUpdateResult(row, result, target) {
  const change = result?.result ?? {};
  const packageResult = change.packageResult;
  // The Host reports this in `code` or `diagnostic` depending on where the
  // refusal happens, so both are matched; missing it means a red dot every cycle
  // for a plugin that can only be fixed by upgrading the Host itself.
  if (await applyIncompatibleUpdate(row, result, target)) return;
  if (change.application === 'failed' || change.application === 'cancelled' || change.error) {
    const failedText = `${change.error?.code ?? ''} ${change.error?.diagnostic ?? ''} ${change.error?.message ?? ''}`;
    if (/not a version newer/i.test(failedText)) {
      // The profile already carries this version (upgraded elsewhere, or a second
      // run after our own success): that is the goal state, not a failure.
      row.status = 'updated';
      row.note = null;
      if (row.to) row.from = row.to;
      return;
    }
    row.status = 'failed';
    // The failing code travels in the error row; a raw enum must not reach the panel.
    row.note = null;
    const code = change.error?.code ?? null;
    const diagnostic = change.error?.diagnostic ?? null;
    // A bare enum tells the user nothing; the two that can actually happen while
    // upgrading get a sentence instead.
    const described =
      change.application === 'cancelled'
        ? `宿主取消了 ${target ?? row.name ?? '插件'} 的更新，未完成应用`
        : code === 'incompatible-version' || diagnostic === 'incompatible-version'
        ? `这个版本与当前 DSH 不兼容，需要更高版本的宿主才能安装（${row.to ?? '新版本'}）`
        : diagnostic || code || `update to ${row.to} failed`;
    pushError('update', target, described, packageResult?.output);
    return;
  }
  if (change.application === 'restart-required') {
    row.status = 'updated';
    row.note = 'restart-required';
    // The installed version is the one we just wrote; leaving `from` on the old
    // value would keep offering the same upgrade and make the Host refuse it.
    if (row.to) row.from = row.to;
    return;
  }
  if (change.application === 'overridden') {
    row.status = 'skipped';
    row.note = 'overridden';
    return;
  }
  row.status = 'updated';
  row.note = null;
  if (row.to) row.from = row.to;
}

/**
 * One check-and-update cycle.
 * @param trigger - what started it: `startup`, `interval`, `panel` or `manual`.
 */
async function runOnce(ctx, trigger, options) {
  const settings = readSettings();
  const autoUpdate =
    settings.autoUpdate && options.autoUpdate !== false && options.allowUpdate !== false;
  const previousSelfAttempt = consumeSelfUpdateState();
  // Once the "updated once" notice has been shown, a failed attempt is still
  // remembered as a fallback. It must never turn into a false "latest" when
  // the registry is unavailable, even though later cycles may retry normally.
  const lastSelfFailure = previousSelfAttempt ? null : lastSelfUpdateFailure();
  // Manifests change when a dependency is installed; a stale cache would keep
  // reporting a dependency that is now present.
  manifestCache.clear();
  resetReport(trigger);
  report.settings = settings;
  report.selfUpdate = previousSelfAttempt ? { ...previousSelfAttempt } : null;
  report.runtime.background = {
    inheritedTransaction: options.inherited === undefined ? null : options.inherited,
    canInstall: options.allowUpdate !== false,
  };
  try {
    report.runtime.hostVersion = harnessVersion(ctx);
    report.runtime.capabilities = probeCapabilities(ctx);
    const managerCapabilities = report.runtime.capabilities.pluginManager.methods;
    let manager;
    let market;
    try {
      manager = ctx.get('pluginManager');
      market = ctx.get('pluginMarket');
    } catch (error) {
      pushError('service', 'pluginManager', `无法访问宿主插件服务：${messageOf(error)}`, null, {
        hint: '更新器会在宿主恢复该服务后继续工作；可先升级 DSH 或重新打开 DSH。',
      });
      return;
    }
    report.runtime.manager = Boolean(manager);
    report.runtime.market = Boolean(market);
    report.runtime.profileDir = profileRoot();
    if (!manager) {
      pushError('service', 'pluginManager', 'plugin manager service is unavailable in this profile');
      return;
    }
    if (!managerCapabilities.listBundles) {
      pushError(
        'compatibility',
        'pluginManager.listBundles',
        `当前 DSH${report.runtime.hostVersion ? ` ${report.runtime.hostVersion}` : ''} 未提供插件列表接口 pluginManager.listBundles，更新器已停止写入操作`,
        null,
        {
          severity: 'error',
          hint: '请更新 dsh-panel-updater；如果它已经是最新版，请暂时使用 DSH 自带的插件页管理插件。',
        },
      );
      return;
    }
    if (!managerCapabilities.listPlugins) {
      pushError(
        'compatibility',
        'pluginManager.listPlugins',
        '当前 DSH 未提供扩展状态接口，仍可检查插件版本，但无法判断扩展是否已加载',
        null,
        { severity: 'warning', hint: '只影响健康状态显示，不影响版本列表和恢复点。' },
      );
    }
    const missingMutators = ['listVersions', 'updateBundle', 'installBundle', 'removeBundle', 'setBundleEnabled', 'setPluginEnabled']
      .filter((method) => method !== 'listVersions' && !managerCapabilities[method]);
    if (missingMutators.length > 0) {
      pushError(
        'compatibility',
        'pluginManager.actions',
        `当前 DSH 精简了部分插件管理接口，受影响的操作已自动停用：${missingMutators.join('、')}`,
        null,
        {
          severity: 'warning',
          hint: '版本查看与仍受支持的只读操作不受影响；升级 dsh-panel-updater 后会自动使用新接口。',
        },
      );
    }

    let bundles = [];
    try {
      bundles = await manager.listBundles();
    } catch (error) {
      pushError('list-bundles', null, error);
      return;
    }

    const marketEntries = market ? (await readSources(market)).entries : new Map();

    // Live Loader entries, so every row can report whether its extensions loaded.
    let entries = new Map();
    try {
      const live = managerCapabilities.listPlugins ? await manager.listPlugins() : [];
      entries = new Map(live.map((item) => [String(item.entryId), item]));
    } catch {
      entries = new Map();
    }

    /**
     * Host-shipped bundles are not the profile owner's to manage: they arrive
     * with the DSH installation, cannot be upgraded from a registry, and must
     * never be offered an uninstall button. A newer DSH may add one (0.3.0 did,
     * `@deepseek-ai/dsh-desktop-host`), so this is a pattern, not a fixed list.
     */
    const isHostShipped = (item) =>
      String(item.name ?? '').startsWith('@deepseek-ai/') ||
      ['dsh-base', 'dsh-web-app', 'dsh-headless', 'dsh-sdk-app', 'dsh-acp-app', 'dsh-sdk-minimal'].includes(
        String(item.name ?? ''),
      );
    const targets = bundles.filter(
      (item) =>
        item.availability === 'profile' &&
        item.version &&
        item.name &&
        !isHostShipped(item),
    );

    const historyEntries = readUpdateHistory();
    const checkpointEntries = await listCheckpoints(profileRoot());
    for (const bundle of targets) {
      const listed = marketEntries.get(bundle.name);
      const manifest = readManifest(bundle.name);
      const deps = checkDependencies(bundle.name, manifest);
      // Only a dependency the market lists is installable: plain libraries cannot
      // be added as bundles, so offering that button would be a lie.
      deps.installable = deps.missing.filter((dep) => marketEntries.has(dep));
      const isSelf = bundle.name === SELF_NAME;
      // `listBundles` gives a registry copy a version/range spec; links, files
      // and Git checkouts are owned by their developer and are never replaced.
      const selfUpdateable = isSelf && categorize(bundle) === 'registry';
      const row = {
        name: bundle.name,
        from: bundle.version,
        to: null,
        status: 'current',
        note: null,
        source: null,
        links: buildLinks(bundle, listed),
        /** The exact install spec this profile used, reused when exporting. */
        spec: safeSpec(bundle.source ?? ''),
        /** What another device could install this from; null means manual only. */
        remote: resolveRemoteSpec(bundle, listed, readManifest(bundle.name)),
        /** Platform declaration, so another device can judge compatibility. */
        platform: platformMeta(readManifest(bundle.name)),
        /** Shown in the expanded row; never used for a decision. */
        description: (() => {
          const raw = manifest && manifest.description;
          if (typeof raw === 'string') return raw.slice(0, 600);
          if (raw && typeof raw === 'object') {
            for (const key of ['zh', 'en']) if (typeof raw[key] === 'string') return raw[key].slice(0, 600);
          }
          return '';
        })(),
        // Keep the updater's own group in the report even when it came from npm:
        // `selfUpdateable` is the trust decision, category is presentation.
        category: isSelf ? 'self' : categorize(bundle),
        /** Install time of the package directory, for the panel's sort menu. */
        installedAt: installedMoment(bundle.name),
        deps,
        runtime: runtimeHealth(bundle, entries),
        enabled: bundle.enabled !== false,
        /** Previous installed version, when this panel has a reversible update. */
        rollback: rollbackFor(historyEntries, bundle.name, bundle.version),
        /** Local, integrity-checked pre-upgrade safety points for this bundle. */
        restorePoints: checkpointEntries.filter((item) => item.name === bundle.name).map(checkpointSummary),
        /** Only an npm-installed updater may replace itself; local copies are frozen. */
        selfUpdateable,
      };
      report.plugins.push(row);
      report.counts.checked += 1;

      if (isSelf) row.note = selfUpdateable ? (settings.autoUpdate ? 'self-auto' : null) : 'self-local';

      let candidate = null;
      // A local install (`file:` / `link:`) has no registry entry to ask, but its
      // own package.json names a repository. When that repository publishes
      // releases, follow the release tag and fetch the published tarball.
      const localInstall = !isSelf && /^(file|link):/i.test(String(bundle.source ?? ''));
      const localRepo = localInstall ? githubRepoOf(readManifest(bundle.name)) : null;
      const npmArchive = !isSelf ? npmArchiveSource(bundle) : null;
      const canInstallCandidate = (version) =>
        replacementInstallSpec(bundle, version)
          ? Boolean(managerCapabilities.installBundle && managerCapabilities.removeBundle)
          : Boolean(managerCapabilities.updateBundle);
      if (bundle.update === 'git') {
        row.note = 'git';
      } else if (localRepo) {
        if (!managerCapabilities.installBundle) {
          row.note = 'api-unavailable';
        } else {
        const latest = await latestGithubRelease(localRepo.owner, localRepo.repo);
        if (latest.tag) {
          candidate = latest.tag;
          row.source = `github:${localRepo.owner}/${localRepo.repo}`;
          row.note = null;
        } else {
          // 403/429 is GitHub's anonymous API quota: say so in the row without a
          // warning per cycle, and the fetch above already waits for the reset.
          row.note =
            latest.status === 403 || latest.status === 429 ? 'github-rate-limited' : 'not-updatable';
          if (latest.error) {
            pushError('github-release', bundle.name, `GitHub release 查询失败: ${latest.error}`, null, {
              severity: 'warning',
            });
          }
        }
        }
      } else if (localInstall) {
        // A local directory/link without repository metadata is private by
        // nature. Do not ask npm under its local alias and pretend its origin
        // is the registry: there is simply no remote source to pull.
        row.note = 'not-updatable';
      } else if (npmArchive) {
        // A registry tarball URL is still a named npm package. DSH's manager
        // refuses listVersions for direct archive specs, so compare its name
        // with npm ourselves; replacement uses an exact name@version install.
        if (!managerCapabilities.installBundle || !managerCapabilities.removeBundle) {
          row.note = 'api-unavailable';
        } else {
          try {
            const latest = await npmLatestVersion(npmArchive.name);
            if (latest.version) {
              candidate = latest.version;
              row.source = 'registry';
            } else if (latest.error) {
              pushError('registry', bundle.name, `npm registry 查询失败: ${latest.error}`, null, {
                severity: 'warning',
              });
            } else {
              row.note = 'not-updatable';
            }
          } catch (error) {
            pushError('registry', bundle.name, error);
            row.status = 'failed';
            row.note = 'registry-error';
            continue;
          }
        }
      } else if (!isSelf && !aliasTarget(bundle.source) && !managerCapabilities.listVersions) {
        // A newer Host may replace or remove listVersions. Keep the installed
        // inventory useful instead of turning the whole cycle into failures.
        row.note = 'api-unavailable';
      } else {
        try {
          // The plugin manager's `listVersions` only answers for versions installed
          // from the registry under their own name. The updater itself (a link
          // install) and npm-alias installs get their answer straight from npm.
          const alias = aliasTarget(bundle.source);
          const directName =
            isSelf ? bundle.name : alias && alias.name && alias.name !== bundle.name ? alias.name : null;
          if (directName) {
            const latest = await npmLatestVersion(directName);
            if (latest.version) {
              if (!canInstallCandidate(latest.version)) {
                row.note = 'api-unavailable';
              } else {
                candidate = latest.version;
                row.source = 'registry';
              }
            } else if (latest.error) {
              if (isSelf && !selfUpdateable) row.note = 'self-local';
              else {
                pushError('registry', bundle.name, `npm registry 查询失败: ${latest.error}`, null, {
                  severity: 'warning',
                });
              }
            } else {
              row.note = 'not-updatable';
            }
          } else {
            if (!managerCapabilities.listVersions) {
              row.note = 'api-unavailable';
            } else {
              const list = await listVersionsBounded(manager, bundle.name);
              const picked = pickRegistryVersion(list);
              if (picked.version) {
                candidate = picked.version;
                row.source = 'registry';
              } else if (list.status === 'refused' && list.problem === 'network') {
                pushError(
                  'registry',
                  bundle.name,
                  list.reason || 'registry lookup failed',
                  (list.attempts ?? [])
                    .map((attempt) => `${attempt.registry ?? 'pnpm default'}: ${attempt.problem ?? 'unknown'} ${attempt.reason ?? ''}`.trim())
                    .join('\n'),
                );
                row.status = 'failed';
                row.note = 'registry-network';
                continue;
              } else if (picked.problem) {
                row.note = picked.problem;
              }
            }
          }
        } catch (error) {
          if (isSelf && !selfUpdateable) {
            row.note = 'self-local';
          } else {
            pushError('registry', bundle.name, error);
            row.status = 'failed';
            row.note = 'registry-error';
            continue;
          }
        }
      }

      const listedVersion = listed?.version;
      if (listedVersion && compareVersions(listedVersion, candidate ?? row.from) === 1) {
        if (!canInstallCandidate(listedVersion)) {
          candidate = null;
          row.note = 'api-unavailable';
        } else {
          candidate = listedVersion;
          row.source = `market:${listed.url}`;
        }
      }

      // An npm alias is published under another name and `listVersions` only
      // serves installed dependency names, so say why it cannot be checked
      // automatically instead of leaving a bare "no source to pull".
      const alias = aliasTarget(bundle.source);
      if (alias && alias.name !== bundle.name && (row.note === 'not-updatable' || row.note === 'not-found')) {
        row.note = 'alias-manual';
      }

      if (isSelf && !selfUpdateable) {
        // A linked/dev checkout may be ahead of npm or carry uncommitted work.
        // Never turn the Host's package manager loose on the developer's tree.
        row.to = row.from;
        row.status = 'current';
        row.note = 'self-local';
        report.counts.current += 1;
        continue;
      }

      if (isSelf && selfUpdateable && previousSelfAttempt?.to === row.from) {
        if (['succeeded', 'pending'].includes(previousSelfAttempt.phase)) {
          // The target version on disk is the proof that activation happened.
          // Pending means the process stopped before the outcome was written.
          // Consume the hand-off here even when an even newer release exists.
          row.to = row.from;
          row.status = 'updated';
          row.note = 'self-updated';
          report.counts.updated += 1;
          if (previousSelfAttempt.phase === 'pending') {
            writeSelfUpdateState({ ...previousSelfAttempt, phase: 'succeeded', consumed: true });
          }
          report.selfUpdate = { ...previousSelfAttempt, phase: 'succeeded' };
          continue;
        }
        // A consumed failure whose target is already the installed version
        // must not latch the row forever. Since the target is on disk now,
        // continue normal candidate resolution (newer releases, or a retry).
      }
      // A failed or interrupted attempt normally leaves the previous version in
      // place. Keep that failure visible even if the registry is offline, the
      // release was withdrawn, or an older release is now the only candidate.
      const unreadFailure =
        previousSelfAttempt && ['failed', 'pending'].includes(previousSelfAttempt.phase)
          ? previousSelfAttempt
          : null;
      const knownFailure = unreadFailure ?? lastSelfFailure;
      const interruptedSelf =
        isSelf &&
        selfUpdateable &&
        knownFailure &&
        compareVersions(knownFailure.to, row.from) === 1 &&
        (!candidate ||
          compareVersions(candidate, knownFailure.to) < 0 ||
          (unreadFailure && compareVersions(candidate, unreadFailure.to) !== 1));
      if (interruptedSelf) {
        const target = knownFailure.to;
        const pending = knownFailure.phase === 'pending';
        const why = pending
          ? '上次自身更新在完成前中断，当前仍是原版本'
          : knownFailure.error || '自身更新未成功，宿主已保留原版本';
        row.to = target;
        row.status = 'failed';
        row.note = 'self-update-failed';
        pushError(
          'self-update',
          SELF_NAME,
          pending ? `上次更新到 ${target} 未完成，当前仍是 ${row.from}` : `更新到 ${target} 未成功：${why}`,
          null,
          {
            hint: '当前版本仍在运行。可点「立即检查」或重试按钮再试一次；也可到 GitHub Releases 下载安装包手动更新。',
          },
        );
        continue;
      }

      if (!candidate || compareVersions(candidate, row.from) !== 1) {
        row.to = row.from;
        if (row.status !== 'skipped') {
          row.status = 'current';
          report.counts.current += 1;
        }
        continue;
      }

      row.to = candidate;
      // A failed self-install must be reported by the instance that takes over
      // after rollback, but should not be attempted a second time immediately.
      // A manual check or the next scheduled cycle retries the same release.
      if (
        isSelf &&
        selfUpdateable &&
        previousSelfAttempt &&
        ['failed', 'pending'].includes(previousSelfAttempt.phase) &&
        previousSelfAttempt.from === bundle.version &&
        previousSelfAttempt.to === candidate
      ) {
        const why =
          previousSelfAttempt.error ||
          (previousSelfAttempt.phase === 'pending'
            ? '上次自身更新在完成前中断，当前仍是原版本'
            : '自身更新未成功，宿主已保留原版本');
        row.status = 'failed';
        row.note = 'self-update-failed';
        pushError('self-update', SELF_NAME, `更新到 ${candidate} 未成功：${why}`, null, {
          hint: '当前版本仍在运行。可点「立即检查」或重试按钮再试一次；也可到 GitHub Releases 下载安装包手动更新。',
        });
        continue;
      }
      const ignoredKey = `${bundle.name}@${candidate}`;
      if (settings.ignoredVersions.includes(ignoredKey)) {
        // A skipped version stays visible and reversible: it is not an error,
        // and a later newer release is considered on its own merits.
        row.status = 'skipped';
        row.note = 'version-ignored';
        row.ignoredVersion = candidate;
        report.counts.skipped += 1;
        continue;
      }
      const blocked = blockedVersions.get(bundle.name);
      const blockedVersion = blocked && typeof blocked === 'object' ? blocked.version : blocked;
      // A refusal is only valid for the Host that produced it. Once the Host itself
      // has been upgraded (or the plugin ships a different candidate, handled by the
      // version check above), the old verdict no longer applies and we try again.
      const blockedHost = blocked && typeof blocked === 'object' ? blocked.hostVersion : null;
      const runningHost = harnessVersion(ctx);
      const hostMoved = Boolean(blockedHost && runningHost && blockedHost !== runningHost);
      if (hostMoved) blockedVersions.delete(bundle.name);
      if (blockedVersion === candidate && !hostMoved) {
        // Already refused by this Host once, so the installer is not asked again —
        // but the reason is still true and still reported, otherwise the panel
        // quietly claims there is nothing to fix.
        const requiresHost = blocked && typeof blocked === 'object' ? blocked.requiresHost : null;
        const hostVersion = blocked && typeof blocked === 'object' ? blocked.hostVersion : null;
        row.status = 'skipped';
        row.note = 'incompatible-host';
        row.requiresHost = requiresHost ?? null;
        row.hostVersion = hostVersion ?? null;
        report.counts.skipped += 1;
        pushError(
          'update',
          bundle.name,
          requiresHost
            ? `${candidate} 要求 DSH ${requiresHost}${hostVersion ? `，当前 ${hostVersion}` : ''}，已跳过升级`
            : `${candidate} 要求更高版本的 DSH，当前宿主不满足，已跳过升级`,
          null,
          {
            severity: 'warning',
            hint: requiresHost
              ? `这个版本需要 DSH ${requiresHost}（可能尚未标记为 latest 的预发布版本）。升级 DSH 后重新检查，升级按钮会自动恢复。`
              : '升级 DSH 后重新检查，升级按钮会自动恢复。',
          },
        );
        continue;
      }
      if (!autoUpdate) {
        row.status = 'skipped';
        row.note = options.allowUpdate === false ? 'deferred' : 'auto-update-off';
        report.counts.skipped += 1;
        continue;
      }

      const tracked = (report.plugins ?? []).find((item) => item.name === bundle.name);
      const releaseSource =
        tracked && typeof tracked.source === 'string' && tracked.source.startsWith('github:') ? tracked.source : null;
      // The user is driving the panel (single upgrade, bulk upgrade, repair or
      // import). Do not start a background install underneath them; the next
      // cycle will offer the same version again.
      if (!beginPackages()) {
        row.status = 'skipped';
        row.note = 'deferred';
        report.counts.skipped += 1;
        continue;
      }
      let checkpoint = null;
      try {
        if (!isSelf) {
          try {
            checkpoint = await makeCheckpoint(bundle, candidate, 'update', Boolean(releaseSource));
          } catch (error) {
            row.status = 'failed';
            row.note = 'checkpoint-failed';
            pushError('checkpoint', bundle.name, error);
            continue;
          }
        }
        let result;
        if (isSelf && selfUpdateable) {
          const attempt = writeSelfUpdateState({
            from: bundle.version,
            to: candidate,
            at: Date.now(),
            phase: 'pending',
          });
          report.selfUpdate = { ...attempt, consumed: false };
        }
        if (localRepo && releaseSource) {
          // Automatic install of a GitHub release: download its tarball, then
          // hand the plugin manager a file: spec (updateBundle is registry-only).
          const [owner, repo] = releaseSource.slice('github:'.length).split('/');
          const released = await installGithubRelease(manager, bundle.name, owner, repo);
          result = released.done ? { result: released.done } : null;
        } else {
          const replacement = replacementInstallSpec(bundle, candidate);
          if (replacement) {
            const outcome = await reinstallBundleVersion(manager, bundle.name, bundle, replacement);
            result = { result: outcome.result };
          } else {
            result = await manager.updateBundle(bundle.name, candidate);
          }
        }
        if (isSelf && selfUpdateable) {
          const change = result?.result ?? {};
          const failed = changeFailed(change);
          const why = change.error?.diagnostic || change.error?.message || change.error?.code || null;
          const attempt = writeSelfUpdateState({
            from: bundle.version,
            to: candidate,
            at: Date.now(),
            phase: failed ? 'failed' : 'succeeded',
            application: typeof change.application === 'string' ? change.application : null,
            error: failed ? why || '宿主未能激活新版本' : null,
          });
          report.selfUpdate = { ...attempt, consumed: false };
        }
        await applyUpdateResult(row, result, bundle.name);
        if (!isSelf && row.status === 'failed' && checkpoint) {
          const recovery = await restorePoint(manager, bundle.name, checkpoint, bundle);
          row.restorePoints = await restorePointsFor(bundle.name);
          if (recovery.ok) {
            row.note = 'update-failed-restored';
          } else {
            row.note = 'recovery-needed';
            pushError('recovery', `${bundle.name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
        }
        if (isSelf && selfUpdateable) {
          if (row.status === 'updated' && row.note !== 'restart-required') row.note = 'self-updated';
          // A generic Host failure clears the row note in applyUpdateResult.
          // Keep our own explanation so "失败" never falls back to "最新".
          if (row.status === 'failed') row.note = 'self-update-failed';
        }
        // A failed update already counted itself through `pushError`.
        if (row.status === 'updated') {
          report.counts.updated += 1;
          report.installSeq += 1;
          // Self replaces the running UI; its rollback is intentionally not
          // offered (see runAction), so do not leave an unusable history entry.
          const recorded = isSelf ? null : recordUpdateHistory({
            name: bundle.name,
            from: bundle.version,
            to: row.to ?? candidate,
            sourceSpec: bundle.source,
            release: Boolean(releaseSource),
            application: result?.result?.application ?? null,
            checkpointId: checkpoint?.id ?? null,
          });
          if (checkpoint) row.restorePoints = await restorePointsFor(bundle.name);
          row.rollback = recorded && recorded.rollbackable
            ? { from: recorded.from, to: recorded.to, at: recorded.at, kind: recorded.kind }
            : null;
        }
        else if (row.status !== 'failed') report.counts.skipped += 1;
      } catch (error) {
        const text = messageOf(error);
        if (/HMR transactions cannot be nested/.test(text)) {
          // The cycle inherited an activation transaction; the panel run installs it.
          row.status = 'skipped';
          row.note = 'deferred';
          report.counts.skipped += 1;
          if (isSelf && selfUpdateable) {
            // No self-upgrade was started: forget the pending hand-off so the
            // next cycle does not treat this skipped attempt as an interrupted install.
            clearSelfUpdateState();
            report.selfUpdate = null;
          }
          continue;
        }
        row.status = 'failed';
        row.note = 'update-threw';
        pushError('update', bundle.name, error);
        if (isSelf && selfUpdateable) {
          const attempt = writeSelfUpdateState({
            from: bundle.version,
            to: candidate,
            at: Date.now(),
            phase: 'failed',
            error: text,
          });
          report.selfUpdate = { ...attempt, consumed: false };
        }
        if (!isSelf && checkpoint) {
          const recovery = await restorePoint(manager, bundle.name, checkpoint, bundle);
          if (row.status === 'failed') {
            row.restorePoints = await restorePointsFor(bundle.name);
            if (recovery.ok) {
              row.note = 'update-failed-restored';
            } else {
              row.note = 'recovery-needed';
              pushError('recovery', `${bundle.name}@${checkpoint.from}`, recovery.error || '恢复失败');
            }
          } else if (!recovery.ok) {
            pushError('recovery', `${bundle.name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
        }
      } finally {
        endPackages();
      }
    }
  } finally {
    report.running = false;
    report.finishedAt = Date.now();
    report.lastRunFailed = report.counts.failed > 0;
  }
}

/**
 * Host body of the updater bundle.
 * @param ctx - Host root context.
 * @param config - optional row configuration (`autoUpdate`, `intervalMinutes`).
 */
export function apply(ctx) {
  // A hot plugin reload may reuse the process-wide report while evaluating a
  // newer module. Refresh provenance on every activation so a hot-updated
  // backend never advertises the previous package/build.
  report.runtime = { ...report.runtime, build: BUILD, version: VERSION };
  let inFlight = null;
  /** A source re-read asked for while one was already running. */
  let retryPending = false;
  let sourceReadInProgress = false;
  /** Re-armed whenever the user saves new settings. */
  let reschedule = null;
  report.settings = readSettings();

  /**
   * One delayed, silent re-read after an unreachable source. The index answers
   * intermittently, so a single timeout should not be the last word; this runs
   * at most once per cycle and never reports a new warning of its own.
   */
  let silentSourceRetry = null;
  const queueSilentSourceRetry = () => {
    if (silentSourceRetry) return;
    silentSourceRetry = setTimeout(() => {
      silentSourceRetry = null;
      if (inFlight) return;
      const unreachable = (report.sources ?? []).filter((row) => !row.reachable);
      if (unreachable.length > 0) void retrySources().catch(() => {});
    }, 45_000);
    if (typeof silentSourceRetry.unref === 'function') silentSourceRetry.unref();
  };

  /**
   * One delayed retry when a GitHub release look-up could not read the API and
   * fell back to the release page in vain. Waits for the quota window to reopen
   * instead of leaving "will retry later" as an unkept promise.
   */
  let silentGithubRetry = null;
  const queueGithubRetry = () => {
    if (silentGithubRetry) return;
    let until = 0;
    for (const entry of githubReleaseCache.values()) {
      if ((entry.status === 403 || entry.status === 429) && entry.until > Date.now()) {
        until = until === 0 ? entry.until : Math.min(until, entry.until);
      }
    }
    const wait = Math.min(
      60 * 60 * 1000,
      Math.max(30_000, (until || Date.now() + 10 * 60 * 1000) - Date.now() + 5000),
    );
    silentGithubRetry = setTimeout(() => {
      silentGithubRetry = null;
      if (inFlight) return;
      if ((report.plugins ?? []).some((row) => row.note === 'github-rate-limited')) {
        checkInBackground('github-retry');
      }
    }, wait);
    if (typeof silentGithubRetry.unref === 'function') silentGithubRetry.unref();
  };

  /**
   * Run one cycle, joining the cycle already running instead of stacking another.
   * @param trigger - what started it.
   * @param options - `allowUpdate: false` forces a read-only pass.
   */
  let actionInFlight = false;
  let queuedCheck = null;
  const queueCheckAfterBusy = (trigger, options = {}) => {
    if (!queuedCheck) {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      queuedCheck = { trigger, options: { ...options }, promise, resolve };
    } else {
      // The latest request carries the user's intent; return one shared promise.
      queuedCheck.trigger = trigger;
      queuedCheck.options = { ...options };
    }
    return queuedCheck.promise;
  };
  const startQueuedCheck = () => {
    const queued = queuedCheck;
    if (!queued) return;
    queuedCheck = null;
    Promise.resolve()
      .then(() => check(queued.trigger, queued.options))
      .then(queued.resolve, queued.resolve);
  };
  const drainPendingWork = () => {
    if (
      inFlight ||
      actionInFlight ||
      packagesBusy ||
      sourceReadInProgress ||
      (report.upgradeAll && report.upgradeAll.running) ||
      Boolean(report.sync && report.sync.running)
    ) {
      return;
    }
    // A source-only refresh is cheaper than a full cycle and must finish before
    // that queued cycle reads the same report/source tables.
    if (retryPending) {
      retryPending = false;
      void retrySources().catch(() => {});
      return;
    }
    startQueuedCheck();
  };
  const check = (trigger, options = {}) => {
    if (inFlight) return queueCheckAfterBusy(trigger, options);
    // A mutation owns the current report while it changes rows. Never discard
    // the caller's request: queue it and run one fresh cycle as soon as the
    // mutation releases its package lock, so the panel never settles on stale
    // rows and concurrent status checks cannot reset a running operation.
    if (
      actionInFlight ||
      packagesBusy ||
      sourceReadInProgress ||
      (report.upgradeAll && report.upgradeAll.running) ||
      Boolean(report.sync && report.sync.running)
    ) {
      return queueCheckAfterBusy(trigger, options);
    }
    inFlight = runOnce(ctx, trigger, { ...options }).finally(() => {
      inFlight = null;
      if ((report.sources ?? []).some((row) => !row.reachable)) queueSilentSourceRetry();
      if ((report.plugins ?? []).some((row) => row.note === 'github-rate-limited')) queueGithubRetry();
      drainPendingWork();
    });
    return inFlight;
  };

  /**
   * A scheduled cycle leaves the activation transaction first.
   * The capability is resolved per trigger: during `apply` the HMR service may
   * still be mounting, and its absence at that instant must not permanently
   * demote every later background cycle to read-only.
   */
  const checkInBackground = (trigger) => {
    const scope = backgroundScope(ctx);
    const inherited = scope.inherited();
    let started = null;
    scope.run(() => {
      started = check(trigger, { allowUpdate: scope.canInstall, inherited });
    });
    // The scheduler waits for this promise before arming the next interval, so
    // a slow cycle is measured from its finish rather than from its start.
    return Promise.resolve(started).catch(() => {});
  };

  /**
   * One explicit per-plugin action, so the panel is not a read-only report:
   * `upgrade` re-reads the registry and installs whatever is newest, `repair`
   * remounts the Loader entries that failed, and `install-deps` installs the
   * peer bundles this package declares and the profile lacks.
   */
  /**
   * Dismiss or restore reported problems.
   *
   * A problem is identified by `stage:target`, so dismissing it silences that
   * one shape (this plugin's incompatible release, this source timing out) and
   * not every warning. The list lives with the settings, which is what makes the
   * silence survive a restart — the whole point of the button.
   */
  const acknowledge = (body) => {
    const action = String(body?.action ?? '');
    const key = String(body?.key ?? '');
    const ignored = new Set(readSettings().ignored ?? []);
    const keyOf = (row) => row.key ?? ignoreKey(row.stage, row.target);
    /** Flip the flag on the rows already in the report instead of deleting them. */
    const flag = (predicate, value) => {
      for (const row of report.errors) {
        if (predicate(row)) row.ignored = value;
      }
    };
    if (action === 'ignore') {
      if (!key) return { ok: false, error: '缺少要忽略的条目' };
      ignored.add(key);
      flag((row) => keyOf(row) === key, true);
    } else if (action === 'unignore') {
      if (!key) return { ok: false, error: '缺少要恢复的条目' };
      ignored.delete(key);
      flag((row) => keyOf(row) === key, false);
    } else if (action === 'clear') {
      ignored.clear();
      // Restoring is what the user sees: every suppressed row comes back at once.
      flag(() => true, false);
    } else if (action === 'ignore-all') {
      for (const row of report.errors) {
        ignored.add(keyOf(row));
        row.ignored = true;
      }
    } else {
      return { ok: false, error: '未知操作' };
    }
    writeSettings({ ignored: [...ignored] });
    const active = report.errors.filter((row) => !row.ignored);
    report.counts.failed = active.filter((row) => row.severity === 'error').length;
    report.counts.warned = active.filter((row) => row.severity === 'warning').length;
    report.lastRunFailed = report.counts.failed > 0;
    return { ok: true, ignored: [...ignored] };
  };

  /**
   * Reflect a manual update in its report row right away: the row must stop
   * offering the version that was just installed, without waiting for a new check.
   */
  const moveRowBucket = (from, to) => {
    const fields = { current: 'current', updated: 'updated', skipped: 'skipped' };
    if (fields[from]) report.counts[fields[from]] = Math.max(0, (report.counts[fields[from]] ?? 0) - 1);
    if (fields[to]) report.counts[fields[to]] = (report.counts[fields[to]] ?? 0) + 1;
  };
  const settleUpdatedRow = (
    name,
    version,
    application,
    { bundle = null, release = false, checkpointId = null } = {},
  ) => {
    const row = (report.plugins ?? []).find((item) => item.name === name);
    if (!row) return;
    const previous = row.from;
    const previousStatus = row.status;
    row.to = version;
    row.from = version;
    row.status = 'updated';
    row.note =
      application === 'restart-required' ? 'restart-required' : name === SELF_NAME ? 'self-updated' : null;
    delete row.ignoredVersion;
    // The updater does not expose self-rollback; never record a dead action.
    const recorded = name === SELF_NAME
      ? null
      : recordUpdateHistory({
          name,
          from: previous,
          to: version,
          sourceSpec: bundle?.source,
          release,
          application,
          checkpointId,
        });
    row.rollback = recorded && recorded.rollbackable
      ? { from: recorded.from, to: recorded.to, at: recorded.at, kind: recorded.kind }
      : null;
    // The panel uses this to notice that an update really happened in this
    // session, then reloads once the package operation is no longer busy.
    moveRowBucket(previousStatus, 'updated');
    report.installSeq = (report.installSeq ?? 0) + 1;
  };

  /**
   * Keep or release one pending version without touching the installed files.
   * The list persists in settings, so the decision survives restarts and sync.
   */
  const setVersionIgnored = (name, version, ignore) => {
    const row = (report.plugins ?? []).find((item) => item.name === name);
    if (name === SELF_NAME && !row?.selfUpdateable) {
      return { ok: false, error: '本地或自定义安装的更新器不会被自动覆盖' };
    }
    const wanted = String(version ?? row?.ignoredVersion ?? row?.to ?? '').trim().slice(0, 80);
    if (!row || !wanted) return { ok: false, error: '没有找到这个待处理版本，请重新检查' };
    const key = `${name}@${wanted}`;
    const preference = readSettings();
    const current = preference.ignoredVersions ?? [];
    let saved;
    if (ignore) {
      if (row.to !== wanted || compareVersions(wanted, row.from) !== 1) {
        return { ok: false, error: '只能忽略尚未安装的新版本' };
      }
      saved = writeSettings({ ignoredVersions: [...new Set([...current, key])] });
      const wasStatus = row.status;
      moveRowBucket(wasStatus, 'skipped');
      row.status = 'skipped';
      row.note = 'version-ignored';
      row.ignoredVersion = wanted;
    } else {
      saved = writeSettings({ ignoredVersions: current.filter((entry) => entry !== key) });
      if (row.note === 'version-ignored') {
        // Releasing a held version makes it actionable again, not "latest".
        // Keep it in the skipped bucket until the next cycle: with automatic
        // updates enabled the Host will install it then; with them disabled
        // (or this being a deferred cycle) the client shows it as available.
        row.status = 'skipped';
        row.note = preference.autoUpdate === false ? 'auto-update-off' : 'deferred';
        delete row.ignoredVersion;
      }
    }
    report.settings = saved;
    return { ok: true, status: ignore ? 'ignored' : 'restored', version: wanted };
  };

  /**
   * Silence an unverified row without pretending it is up to date. The key is
   * pinned to the installed version so a later version gets a fresh check; the
   * raw `note` is preserved, which lets the panel offer an easy restore.
   */
  const setUnverifiedIgnored = (name, version, ignore) => {
    const row = (report.plugins ?? []).find((item) => item.name === name);
    const installed = String(row?.from ?? '').trim().slice(0, 80);
    const wanted = String(version ?? (ignore ? installed : '')).trim().slice(0, 80);
    if (!row || !installed) return { ok: false, error: '没有找到这个插件的当前版本，请重新检查' };
    if (!wanted || (ignore && wanted !== installed)) {
      return { ok: false, error: '只能忽略当前安装版本的未核对状态' };
    }
    const key = `${name}@${wanted}`;
    const preference = readSettings();
    const current = preference.ignoredChecks ?? [];
    if (ignore) {
      const hasNewer = Boolean(row.to) && row.to !== row.from;
      const canSilence =
        !hasNewer &&
        row.status !== 'failed' &&
        !(Number(row.runtime && row.runtime.failed) > 0) &&
        UNVERIFIED_NOTES.has(String(row.note ?? ''));
      if (!canSilence) return { ok: false, error: '只能忽略无法核对更新的插件状态' };
    }
    const ignoredChecks = ignore
      ? [...new Set([...current, key])]
      : current.filter((entry) => entry !== key);
    const saved = writeSettings({ ignoredChecks });
    report.settings = saved;
    return { ok: true, status: ignore ? 'ignored' : 'restored', version: wanted };
  };

  const runAction = async (name, action, options = {}) => {
    // A registry-installed updater may hand its own upgrade to the Host's HMR
    // transaction. Uninstall, repair, dependency and rollback mutations on
    // itself remain forbidden; local checkouts are refused after listBundles.
    if (name === SELF_NAME && action !== 'upgrade') {
      return { ok: false, error: '更新器只能升级自身，不能对自己执行卸载、修复或回滚' };
    }
    if (actionInFlight) return { ok: false, error: '已有操作正在进行，请稍候' };
    if (inFlight || sourceReadInProgress) {
      return { ok: false, error: '正在检查插件或重读插件源，请稍候再试' };
    }
    if (!beginPackages()) return { ok: false, error: '另一个安装任务正在进行，请稍候' };
    actionInFlight = true;
    try {
    const manager = ctx.get('pluginManager');
    if (!manager) return { ok: false, error: 'the plugin manager service is unavailable' };
    const bundles = await manager.listBundles();
    const bundle = bundles.find((item) => item.name === name);
    if (!bundle) return { ok: false, error: `unknown plugin: ${name}` };
    const actionCapabilities = probeCapabilities(ctx).pluginManager.methods;
    const requireApi = (...methods) => {
      const missing = methods.filter((method) => !actionCapabilities[method]);
      if (missing.length === 0) return null;
      return {
        ok: false,
        status: 'unsupported',
        error: `当前 DSH 未提供 ${missing.map((method) => `pluginManager.${method}`).join('、')}，这项操作已停用；插件列表仍可使用。`,
      };
    };
    const selfUpdateable = name === SELF_NAME && categorize(bundle) === 'registry';
    if (name === SELF_NAME && !selfUpdateable) {
      return { ok: false, error: '这是本地或自定义安装的更新器，不会覆盖它的源码' };
    }

    if (action === 'rollback-options') {
      const info = rollbackSourceInfo(bundle);
      if (!info) {
        return {
          ok: false,
          status: 'unsupported',
          error: '这个插件不是从 npm registry 安装的，没有可回滚的已发布版本',
        };
      }
      const found = await publishedRollbackCandidates(info.lookupName, bundle.version);
      if (!found.ok) {
        return { ok: false, status: 'failed', error: `读取旧版本列表失败：${found.error}` };
      }
      return {
        ok: true,
        status: 'listed',
        name,
        current: bundle.version,
        kind: info.kind,
        versions: found.versions,
        total: found.total,
      };
    }

    if (action === 'rollback') {
      const blocked = requireApi('installBundle', 'removeBundle');
      if (blocked) return blocked;
      const current = String(bundle.version ?? '');
      const info = rollbackSourceInfo(bundle);
      if (!info) {
        return {
          ok: false,
          status: 'failed',
          error: '这个插件不是从 npm registry 安装的；本地、Git 和发布包安装不支持自动回滚到旧版本',
        };
      }
      const entries = readUpdateHistory();
      const record = entries.find(
        (entry) => entry.name === name && entry.to === current && entry.rollbackable && !entry.rolledBackAt,
      );
      if (record && record.kind !== info.kind) {
        return {
          ok: false,
          status: 'failed',
          error: '这个插件的安装来源已经变化，不能沿用旧的更新记录回滚',
        };
      }
      // Older clients sent no version and could only install the recorded
      // previous release. Keep that request valid while the picker may choose
      // any earlier published version. Never trust the client's claim: check
      // the target again against the live registry and the current host verdict.
      let target = typeof options?.version === 'string' ? options.version.trim() : '';
      if (!target && record) target = record.from;
      if (!target) return { ok: false, status: 'failed', error: '请先选择一个要回滚到的旧版本' };
      const comparison = compareVersions(target, current);
      if (comparison === null) return { ok: false, status: 'failed', error: `无效的版本号：${target}` };
      if (comparison >= 0) return { ok: false, status: 'failed', error: `只能回滚到低于当前 ${current} 的版本` };
      const found = await publishedRollbackCandidates(info.lookupName, current);
      if (!found.ok) return { ok: false, status: 'failed', error: `读取旧版本列表失败：${found.error}` };
      const option = found.versions.find((item) => item.version === target);
      if (!option) return { ok: false, status: 'failed', error: `registry 中没有找到早于 ${current} 的版本 ${target}` };
      if (!option.compatible) {
        return {
          ok: false,
          status: 'failed',
          error: option.reason === 'not-bundle'
            ? `${target} 不是可安装的 DSH 插件版本，不能回滚`
            : `${target} 与当前 DSH 版本不兼容，不能回滚到这个版本`,
        };
      }
      // `updateBundle` refuses anything older than the installed version. Move
      // the exact release through a guarded remove/reinstall instead, using the
      // alias form when the local name differs from the published package name.
      const spec = info.kind === 'alias' ? aliasInstallSpec(bundle, target) : `${info.lookupName}@${target}`;
      if (!spec) return { ok: false, status: 'failed', error: '别名安装信息不完整，不能自动回滚' };
      let checkpoint;
      try {
        checkpoint = await makeCheckpoint(bundle, target, 'rollback', false);
      } catch (error) {
        return {
          ok: false,
          status: 'failed',
          error: `无法创建升级前恢复点，已取消回滚：${messageOf(error)}`,
        };
      }
      let result;
      try {
        result = { result: (await reinstallBundleVersion(manager, name, bundle, spec)).result };
      } catch (error) {
        const recovery = await restorePoint(manager, name, checkpoint, bundle);
        const row = report.plugins.find((item) => item.name === name);
        if (row) row.restorePoints = await restorePointsFor(name);
        return {
          ok: false,
          status: recovery.ok ? 'failed-restored' : 'recovery-needed',
          error: `${messageOf(error)}${recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`}`,
        };
      }
      const change = result?.result ?? {};
      if (changeFailed(change)) {
        const recovery = await restorePoint(manager, name, checkpoint, bundle);
        const row = report.plugins.find((item) => item.name === name);
        if (row) row.restorePoints = await restorePointsFor(name);
        return {
          ok: false,
          status: recovery.ok ? 'failed-restored' : 'recovery-needed',
          error: `${changeFailureText(change, 'rollback failed')}${
            recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`
          }`,
        };
      }
      const application = change.application ?? null;
      const now = Date.now();
      // Consume the original update record when it existed. Arbitrary older
      // versions do not need a prior panel update: their audit entry is enough.
      if (record) record.rolledBackAt = now;
      entries.unshift({
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        from: current,
        to: target,
        at: now,
        kind: 'rollback',
        application,
        rollbackable: false,
        rolledBackAt: null,
        checkpointId: checkpoint.id,
      });
      const historySaved = writeUpdateHistory(entries);
      // Pin the version we just backed away from. Otherwise an auto-update
      // cycle would immediately reinstall the newest one before the user could
      // inspect the chosen older version. “恢复此版本” releases this hold.
      const heldKey = `${name}@${current}`;
      report.settings = writeSettings({
        ignoredVersions: [...new Set([...(readSettings().ignoredVersions ?? []), heldKey])],
      });
      const row = report.plugins.find((item) => item.name === name);
      if (row) {
        moveRowBucket(row.status, 'skipped');
        row.from = target;
        row.to = current;
        row.status = 'skipped';
        row.note = 'version-ignored';
        row.ignoredVersion = current;
        row.rollback = null;
        row.restorePoints = await restorePointsFor(name);
        report.installSeq = (report.installSeq ?? 0) + 1;
      }
      return {
        ok: true,
        status: 'rolled-back',
        from: current,
        to: target,
        application,
        historySaved,
      };
    }

    if (action === 'checkpoint') {
      try {
        const row = report.plugins.find((item) => item.name === name);
        const releaseSource =
          String(row?.source ?? '').startsWith('github:') ||
          /^file:.*\.(?:tgz|tar\.gz)(?:$|[?#])/i.test(String(bundle.source ?? ''));
        const checkpoint = await makeCheckpoint(bundle, bundle.version, 'safety', releaseSource);
        if (row) row.restorePoints = await restorePointsFor(name);
        return { ok: true, status: 'checkpointed', checkpoint: checkpointSummary(checkpoint) };
      } catch (error) {
        return { ok: false, status: 'failed', error: `无法保存恢复点：${messageOf(error)}` };
      }
    }

    if (action === 'delete-restore') {
      try {
        const checkpoint = await getCheckpoint(profileRoot(), String(options?.id ?? ''));
        if (checkpoint.name !== name) return { ok: false, status: 'failed', error: '恢复点不属于这个插件' };
        await deleteCheckpoint(profileRoot(), checkpoint.id, { force: options?.force === true });
        const row = report.plugins.find((item) => item.name === name);
        if (row) row.restorePoints = await restorePointsFor(name);
        return { ok: true, status: 'restore-deleted', id: checkpoint.id };
      } catch (error) {
        return { ok: false, status: 'failed', error: `无法删除恢复点：${messageOf(error)}` };
      }
    }

    if (action === 'restore-point') {
      let checkpoint;
      try {
        checkpoint = await getCheckpoint(profileRoot(), String(options?.id ?? ''));
      } catch (error) {
        return { ok: false, status: 'failed', error: messageOf(error) };
      }
      if (checkpoint.name !== name) return { ok: false, status: 'failed', error: '恢复点不属于这个插件' };
      const row = report.plugins.find((item) => item.name === name);
      const installed = await installedVersionOnDisk(profileRoot(), name);
      const current = installed || String(bundle.version ?? '');
      const alreadyExact =
        current === checkpoint.from &&
        checkpoint.status !== 'needs-recovery' &&
        (await installedMatchesCheckpoint(profileRoot(), name, checkpoint.id).catch(() => false)) &&
        (await declarationsMatchCheckpoint(profileRoot(), checkpoint.id).catch(() => false));
      if (alreadyExact) {
        try {
          await verifyCheckpoint(profileRoot(), checkpoint.id);
          let statusWarning = null;
          if (checkpoint.status !== 'restored') {
            try {
              await setCheckpointStatus(profileRoot(), checkpoint.id, 'restored', { restoredAt: Date.now() });
            } catch (error) {
              statusWarning = `当前安装已与恢复点一致，但恢复点状态写回失败：${messageOf(error)}`;
            }
          }
          if (row) row.restorePoints = await restorePointsFor(name);
          return {
            ok: true,
            status: 'restore-current',
            from: current,
            to: current,
            mode: 'already-present',
            unchanged: true,
            ...(statusWarning ? { warning: statusWarning } : {}),
          };
        } catch (error) {
          return { ok: false, status: 'failed', error: messageOf(error) };
        }
      }
      let safety = null;
      let safetyWarning = null;
      try {
        safety = await makeCheckpoint(
          { ...bundle, version: current },
          checkpoint.from,
          'safety',
          checkpoint.kind === 'release',
          [checkpoint.id],
        );
      } catch (error) {
        // A missing/broken installation can still be recovered from its backup;
        // otherwise refuse to overwrite a readable installation without a way back.
        if (installed && checkpoint.status !== 'needs-recovery') {
          return { ok: false, status: 'failed', error: `无法为当前安装创建保护恢复点，已取消还原：${messageOf(error)}` };
        }
        safetyWarning = `当前安装无法创建保护恢复点，仍继续从已校验的恢复点还原：${messageOf(error)}`;
      }
      const restored = await restorePoint(manager, name, checkpoint, bundle);
      if (row) row.restorePoints = await restorePointsFor(name);
      if (!restored.ok) {
        return {
          ok: false,
          status: 'recovery-needed',
          error: restored.error || '恢复失败',
          id: checkpoint.id,
          ...(safetyWarning ? { warning: safetyWarning } : {}),
        };
      }
      const now = Date.now();
      const entries = readUpdateHistory();
      entries.unshift({
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        from: current,
        to: restored.version,
        at: now,
        kind: 'restore',
        application: restored.application ?? null,
        rollbackable: false,
        rolledBackAt: null,
        checkpointId: safety?.id ?? null,
      });
      const historySaved = writeUpdateHistory(entries);
      if (compareVersions(restored.version, current) < 0) {
        report.settings = writeSettings({
          ignoredVersions: [...new Set([...(readSettings().ignoredVersions ?? []), `${name}@${current}`])],
        });
      }
      if (row) {
        moveRowBucket(row.status, 'updated');
        row.from = restored.version;
        row.to = restored.version;
        row.status = 'updated';
        row.note = restored.restartRequired ? 'restart-required' : 'restored-point';
        row.rollback = null;
        delete row.ignoredVersion;
        report.installSeq = (report.installSeq ?? 0) + 1;
      }
      return {
        ok: true,
        status: 'restored-point',
        from: current,
        to: restored.version,
        mode: restored.mode,
        restartRequired: Boolean(restored.restartRequired),
        application: restored.application ?? null,
        safetyId: safety?.id ?? null,
        historySaved,
        ...(safetyWarning ? { warning: safetyWarning } : {}),
        ...(restored.warning ? { restoreWarning: restored.warning } : {}),
      };
    }

    if (action === 'upgrade') {
      // A local install followed through a GitHub release: download the published
      // tarball and hand it to the plugin manager as a `file:` spec.
      const tracked = report.plugins.find((item) => item.name === name);
      if (tracked && typeof tracked.source === 'string' && tracked.source.startsWith('github:')) {
        const blocked = requireApi('installBundle');
        if (blocked) return blocked;
        const [owner, repo] = tracked.source.slice('github:'.length).split('/');
        let checkpoint = null;
        if (name !== SELF_NAME) {
          try {
            checkpoint = await makeCheckpoint(bundle, null, 'update', true);
          } catch (error) {
            return { ok: false, status: 'failed', error: `无法创建升级前恢复点，已取消更新：${messageOf(error)}` };
          }
        }
        let released;
        try {
          released = await installGithubRelease(manager, name, owner, repo);
        } catch (error) {
          if (!checkpoint) return { ok: false, status: 'failed', error: messageOf(error) };
          const recovery = await restorePoint(manager, name, checkpoint, bundle);
          if (tracked) {
            tracked.restorePoints = await restorePointsFor(name);
            tracked.status = 'failed';
            tracked.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
            if (!recovery.ok) pushError('recovery', `${name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
          return {
            ok: false,
            status: recovery.ok ? 'failed-restored' : 'recovery-needed',
            error: `${messageOf(error)}${recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`}`,
          };
        }
        const { tag, done } = released;
        const application = done && done.application;
        const failure = done && done.error;
        if (tracked) {
          if (!tracked.to) tracked.to = String(tag).replace(/^v(?=\d)/i, '');
          const priorStatus = tracked.status;
          if (await applyIncompatibleUpdate(tracked, { result: done }, name)) {
            moveRowBucket(priorStatus, 'skipped');
            tracked.restorePoints = await restorePointsFor(name);
            return {
              ok: false,
              status: 'incompatible-host',
              error: `已跳过与当前宿主不兼容的版本 ${tracked.to ?? tag}`,
            };
          }
        }
        if (application === 'failed' || application === 'cancelled' || failure) {
          let suffix = '';
          let recovered = false;
          if (checkpoint) {
            const recovery = await restorePoint(manager, name, checkpoint, bundle);
            recovered = recovery.ok;
            suffix = recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`;
            if (tracked) {
              tracked.restorePoints = await restorePointsFor(name);
              tracked.status = 'failed';
              tracked.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
              if (!recovery.ok) pushError('recovery', `${name}@${checkpoint.from}`, recovery.error || '恢复失败');
            }
          }
          return {
            ok: false,
            status: recovered ? 'failed-restored' : checkpoint ? 'recovery-needed' : 'failed',
            error: `${changeFailureText(done ?? { application, error: failure }, 'install failed')}${suffix}`,
          };
        }
        settleUpdatedRow(name, tag, application, { bundle, release: true, checkpointId: checkpoint?.id ?? null });
        if (tracked && checkpoint) tracked.restorePoints = await restorePointsFor(name);
        return { ok: true, status: 'updated', from: bundle.version, to: tag, application };
      }
      const alias = aliasTarget(bundle.source);
      const lookupName = alias && alias.name ? alias.name : name;
      const archive = npmArchiveSource(bundle);
      let picked;
      if (archive) {
        const latest = await npmLatestVersion(archive.name);
        if (latest.error) return { ok: false, status: 'failed', error: `npm registry 查询失败: ${latest.error}` };
        picked = { version: latest.version || null };
      } else {
        const blocked = requireApi('listVersions', 'updateBundle');
        if (blocked) return blocked;
        const list = await listVersionsBounded(manager, lookupName);
        picked = pickRegistryVersion(list);
      }
      if (!picked.version || compareVersions(picked.version, bundle.version) !== 1) {
        return { ok: true, status: 'current', version: bundle.version };
      }
      const replacement = replacementInstallSpec(bundle, picked.version);
      if (replacement) {
        const replacementBlocked = requireApi('installBundle', 'removeBundle');
        if (replacementBlocked) return replacementBlocked;
      }
      let result;
      if (name === SELF_NAME) {
        const attempt = writeSelfUpdateState({
          from: bundle.version,
          to: picked.version,
          at: Date.now(),
          phase: 'pending',
        });
        report.selfUpdate = { ...attempt, consumed: false };
        try {
          result = await manager.updateBundle(name, picked.version);
        } catch (error) {
          const why = messageOf(error);
          const failed = writeSelfUpdateState({
            from: bundle.version,
            to: picked.version,
            at: Date.now(),
            phase: 'failed',
            error: why,
          });
          report.selfUpdate = { ...failed, consumed: false };
          return { ok: false, status: 'failed', error: why };
        }
        const change = result?.result ?? {};
        const failed = changeFailed(change);
        const why = change.error?.diagnostic || change.error?.message || change.error?.code || null;
        const outcome = writeSelfUpdateState({
          from: bundle.version,
          to: picked.version,
          at: Date.now(),
          phase: failed ? 'failed' : 'succeeded',
          application: typeof change.application === 'string' ? change.application : null,
          error: failed ? why || '宿主未能激活新版本' : null,
        });
        report.selfUpdate = { ...outcome, consumed: false };
      } else {
        let checkpoint;
        try {
          checkpoint = await makeCheckpoint(bundle, picked.version, 'update', false);
        } catch (error) {
          return { ok: false, status: 'failed', error: `无法创建升级前恢复点，已取消更新：${messageOf(error)}` };
        }
        try {
          result = replacement
            ? { result: (await reinstallBundleVersion(manager, name, bundle, replacement)).result }
            : await manager.updateBundle(name, picked.version);
        } catch (error) {
          const recovery = await restorePoint(manager, name, checkpoint, bundle);
          if (tracked) {
            tracked.restorePoints = await restorePointsFor(name);
            tracked.status = 'failed';
            tracked.to = picked.version;
            tracked.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
            if (!recovery.ok) pushError('recovery', `${name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
          return {
            ok: false,
            status: recovery.ok ? 'failed-restored' : 'recovery-needed',
            error: `${messageOf(error)}${recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`}`,
          };
        }
        const changed = result?.result ?? {};
        if (tracked) {
          tracked.to = picked.version;
          const priorStatus = tracked.status;
          if (await applyIncompatibleUpdate(tracked, result, name)) {
            moveRowBucket(priorStatus, 'skipped');
            tracked.restorePoints = await restorePointsFor(name);
            return {
              ok: false,
              status: 'incompatible-host',
              error: `已跳过与当前宿主不兼容的版本 ${picked.version}`,
            };
          }
        }
        if (changeFailed(changed)) {
          const recovery = await restorePoint(manager, name, checkpoint, bundle);
          if (tracked) {
            tracked.restorePoints = await restorePointsFor(name);
            tracked.status = 'failed';
            tracked.to = picked.version;
            tracked.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
            if (!recovery.ok) pushError('recovery', `${name}@${checkpoint.from}`, recovery.error || '恢复失败');
          }
          return {
            ok: false,
            status: recovery.ok ? 'failed-restored' : 'recovery-needed',
            error: `${changeFailureText(changed, 'update failed')}${
              recovery.ok ? `；已恢复 ${name}@${checkpoint.from}` : `；自动恢复失败：${recovery.error}`
            }`,
          };
        }
        settleUpdatedRow(name, picked.version, changed.application ?? null, { bundle, checkpointId: checkpoint.id });
        if (tracked) tracked.restorePoints = await restorePointsFor(name);
        return {
          ok: true,
          status: 'updated',
          from: bundle.version,
          to: picked.version,
          application: changed.application ?? null,
        };
      }
      const application = result && result.result ? result.result.application : null;
      const error = result && result.result ? result.result.error : null;
      if (application === 'failed' || application === 'cancelled' || error) {
        return {
          ok: false,
          status: 'failed',
          error: changeFailureText({ application, error: error ?? null }, 'update failed'),
        };
      }
      settleUpdatedRow(name, picked.version, application, { bundle, checkpointId: null });
      return { ok: true, status: 'updated', from: bundle.version, to: picked.version, application };
    }

    if (action === 'repair') {
      if (!actionCapabilities.setPluginEnabled && !actionCapabilities.setBundleEnabled) {
        return {
          ok: false,
          status: 'unsupported',
          error: '当前 DSH 未提供重新挂载扩展的接口；请先升级 dsh-panel-updater 或重启 DSH 后再试。',
        };
      }
      const live = actionCapabilities.listPlugins ? await manager.listPlugins() : [];
      /**
       * Remounting changes the live fibers, not the bundle's dependency graph.
       * Re-read them before answering so the row stops advertising a failure
       * the user has just repaired (and a second click is not offered).
       */
      const refreshRuntime = async () => {
        const target = report.plugins.find((item) => item.name === name);
        if (!target) return;
        try {
          const freshEntries = await manager.listPlugins();
          const map = new Map(
            (Array.isArray(freshEntries) ? freshEntries : [])
              .filter((item) => item && item.entryId)
              .map((item) => [String(item.entryId), item]),
          );
          const freshBundles = await manager.listBundles();
          const fresh = (freshBundles ?? []).find((item) => item.name === name);
          if (fresh) target.runtime = runtimeHealth(fresh, map);
        } catch {
          /* The action itself succeeded; a stale badge is not a reason to fail it. */
        }
      };
      const ids = new Set(
        (Array.isArray(bundle.rows) ? bundle.rows : [])
          .map((row) => String(row.entryId ?? ''))
          .filter(Boolean),
      );
      const broken = live.filter(
        (item) => ids.has(String(item.entryId)) && (item.fiberPhase === 'failed' || item.diagnostic),
      );
      if (broken.length === 0) {
        const blocked = requireApi('setBundleEnabled');
        if (blocked) return blocked;
        await manager.setBundleEnabled(name, false);
        const done = await manager.setBundleEnabled(name, true);
        await refreshRuntime();
        return { ok: true, status: 'remounted', application: done && done.application };
      }
      const rows = [];
      for (const item of broken) {
        const blocked = requireApi('setPluginEnabled');
        if (blocked) return blocked;
        try {
          await manager.setPluginEnabled(item.entryId, false);
          const done = await manager.setPluginEnabled(item.entryId, true);
          rows.push({ entryId: item.entryId, application: done && done.application });
        } catch (error) {
          rows.push({ entryId: item.entryId, error: messageOf(error) });
        }
      }
      await refreshRuntime();
      return { ok: true, status: 'repaired', rows };
    }

    if (action === 'install-deps') {
      const blocked = requireApi('installBundle');
      if (blocked) return blocked;
      // Only a peer the market lists is installable: `installBundle` refuses a
      // plain library and rolls the profile back, so never offer to try.
      const row = report.plugins.find((item) => item.name === name);
      const allowed = Array.isArray(row?.deps?.installable) ? row.deps.installable : [];
      const missing = Array.isArray(row?.deps?.missing) ? row.deps.missing : [];
      if (allowed.length === 0) {
        return { ok: true, status: 'not-installable', missing };
      }
      const rows = [];
      for (const dep of allowed) {
        try {
          const done = await manager.installBundle(dep);
          const application = done && done.application;
          const failed = changeFailed(done);
          rows.push({
            name: dep,
            application,
            error: failed ? changeFailureText(done, 'install failed') : null,
          });
        } catch (error) {
          rows.push({ name: dep, error: messageOf(error) });
        }
      }
      return { ok: true, status: 'installed', rows };
    }

    if (action === 'uninstall') {
      const blocked = requireApi('removeBundle');
      if (blocked) return blocked;
      // Removing a bundle reloads the profile's plugin graph; the updater refuses to
      // do that to itself at the top of this function, so it keeps running.
      const done = await manager.removeBundle(name);
      const application = done && done.application;
      if (changeFailed(done)) {
        return {
          ok: false,
          status: 'uninstall-failed',
          error: changeFailureText(done, 'uninstall failed'),
        };
      }
      // The row is gone from this profile now, so it must not survive in the report.
      report.plugins = (report.plugins ?? []).filter((row) => row.name !== name);
      if (report.counts.checked > 0) report.counts.checked = Math.max(0, report.counts.checked - 1);
      // Removing a bundle is a real profile change just like an install or a
      // rollback. Advance the same sequence so an open panel reloads once the
      // action is idle, instead of keeping the removed row on screen.
      report.installSeq = (report.installSeq ?? 0) + 1;
      return { ok: true, status: 'uninstalled', application };
    }

    return { ok: false, error: `unknown action: ${action}` };
    } finally {
      actionInFlight = false;
      endPackages();
      drainPendingWork();
    }
  };

  /**
   * The cheap repair for an unreachable index: re-read every source and rebuild
   * only the source table, without re-querying the registry for twelve packages.
   * A full cycle is still what installs anything.
   */
  const retrySources = async () => {
    const market = ctx.get('pluginMarket');
    if (!market) {
      pushError('service', 'pluginMarket', 'the market service is unavailable in this profile');
      return;
    }
    // One re-read at a time. A second request (an added source followed by a
    // removed one) must still run afterwards, so it is queued, not dropped —
    // otherwise a stale warning from the removed source would never clear.
    if (
      sourceReadInProgress ||
      inFlight ||
      actionInFlight ||
      packagesBusy ||
      (report.upgradeAll && report.upgradeAll.running) ||
      Boolean(report.sync && report.sync.running)
    ) {
      report.retryingSources = true;
      retryPending = true;
      return;
    }
    sourceReadInProgress = true;
    report.retryingSources = true;
    try {
      report.errors = report.errors.filter((row) => !String(row.stage ?? '').startsWith('source'));
      report.counts.warned = report.errors.filter((row) => row.severity === 'warning').length;
      report.counts.failed = report.errors.filter((row) => row.severity === 'error').length;
      report.lastRunFailed = report.counts.failed > 0;
      report.sources = [];
      await readSources(market);
    } finally {
      sourceReadInProgress = false;
      report.retryingSources = false;
      drainPendingWork();
    }
  };

  /**
   * Accept the ways people actually paste a source: a full index URL, a bare
   * host/path (https:// is implied), a GitHub repository URL, or `owner/repo`.
   * The last two expand to the repository's root index on raw.githubusercontent.
   */
  const githubSegment = (value) => {
    try {
      const decoded = decodeURIComponent(value);
      if (!decoded || decoded === '.' || decoded === '..' || /[/\\]/.test(decoded)) return null;
      return encodeURIComponent(decoded);
    } catch {
      return null;
    }
  };
  const rawGithubUrl = (owner, repo, ref, pathParts = [], appendIndex = true) => {
    const parts = [owner, repo, ref, ...pathParts].map(githubSegment);
    if (parts.some((item) => !item)) return null;
    const tail = appendIndex ? [...parts.slice(3), 'index.json'] : parts.slice(3);
    return `https://raw.githubusercontent.com/${parts[0]}/${parts[1]}/${parts[2]}/${tail.join('/')}`;
  };
  const normalizeSource = (raw) => {
    let value = String(raw ?? '').trim();
    if (!value) return { ok: false, error: '请填写插件源地址' };
    value = value.replace(/^[<('"]+/, '').replace(/[>)'",，；;]+$/, '').trim();
    if (!value) return { ok: false, error: '请填写插件源地址' };
    if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(value) && !/\.(json|ya?ml)$/i.test(value)) {
      const [owner, repo] = value.split('/');
      const url = rawGithubUrl(owner, repo, 'HEAD');
      return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 仓库名格式不正确' };
    }
    if (/^(www\.)?github\.com\//i.test(value)) value = `https://${value}`;
    else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(value) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      value = `https://${value}`;
    }
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return { ok: false, error: `无法识别这个地址：${String(raw).slice(0, 120)}` };
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: '插件源必须是 http(s) 地址或 GitHub 仓库' };
    }
    if (parsed.username || parsed.password) return { ok: false, error: '地址里不要包含用户名或密码' };
    parsed.hash = '';
    if (/^www\.github\.com$/i.test(parsed.hostname)) parsed.hostname = 'github.com';
    if (/^github\.com$/i.test(parsed.hostname)) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length === 2) {
        const url = rawGithubUrl(parts[0], parts[1], 'HEAD');
        return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 仓库名格式不正确' };
      }
      if (parts.length >= 4 && parts[2] === 'tree') {
        const rest = parts.slice(4);
        const pointsToFile = rest.length > 0 && /\.(json|ya?ml)$/i.test(rest[rest.length - 1]);
        const url = rawGithubUrl(parts[0], parts[1], parts[3], rest, !pointsToFile);
        return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 地址格式不正确' };
      }
      if (parts.length >= 5 && parts[2] === 'blob') {
        const url = rawGithubUrl(parts[0], parts[1], parts[3], parts.slice(4), false);
        return url ? { ok: true, url, shorthand: 'github' } : { ok: false, error: 'GitHub 地址格式不正确' };
      }
      return { ok: false, error: 'GitHub 地址请填仓库链接、tree/blob 链接或 owner/repo' };
    }
    if (/^raw\.githubusercontent\.com$/i.test(parsed.hostname)) {
      const parts = parsed.pathname.split('/').filter(Boolean);
      const clean = parts.map(githubSegment);
      if (parts.length < 3 || clean.some((item) => !item)) return { ok: false, error: 'GitHub 文件地址格式不正确' };
      const last = parts[parts.length - 1] ?? '';
      if (!/\.[a-z0-9]+$/i.test(last)) clean.push('index.json');
      parsed.pathname = `/${clean.join('/')}`;
    }
    return { ok: true, url: parsed.href };
  };
  const sourceKey = (url) => {
    try {
      return new URL(url).href;
    } catch {
      return String(url ?? '');
    }
  };

  /** Add or remove one or more configured market indexes. */
  const manageSources = async (action, url, urls) => {
    const market = ctx.get('pluginMarket');
    if (!market) return { ok: false, error: '市场服务不可用' };
    let current = [];
    try {
      const listed = market.listIndexes();
      if (!Array.isArray(listed)) throw new Error('pluginMarket.listIndexes() did not return an array');
      current = listed.filter((item) => item && typeof item.url === 'string').map((item) => item.url);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    const rawList = Array.isArray(urls) ? urls : url === undefined ? [] : [url];
    const inputs = rawList
      .flatMap((item) => String(item ?? '').split(/[\s,，;；]+/))
      .map((item) => item.trim())
      .filter(Boolean);
    if (inputs.length === 0) return { ok: false, error: '请填写插件源地址' };
    if (inputs.length > 32) return { ok: false, error: '一次最多添加 32 个源' };
    const normalized = [];
    for (const input of inputs) {
      const parsed = normalizeSource(input);
      if (!parsed.ok) return parsed;
      normalized.push(parsed.url);
    }
    const existing = new Set(current.map(sourceKey));
    let added = [];
    let removed = [];
    let next;
    if (action === 'add') {
      added = [...new Set(normalized)].filter((item) => !existing.has(sourceKey(item)));
      if (added.length === 0) {
        return { ok: false, error: inputs.length === 1 ? '这个源已经在列表里了' : '这些源都已在列表里了' };
      }
      if (current.length + added.length > 32) return { ok: false, error: '插件源最多保留 32 个' };
      next = [...current, ...added];
    } else if (action === 'remove') {
      const wanted = new Set(normalized.map(sourceKey));
      removed = current.filter((item) => wanted.has(sourceKey(item)));
      next = current.filter((item) => !wanted.has(sourceKey(item)));
      if (removed.length === 0) return { ok: false, error: '没有找到这个源' };
    } else {
      return { ok: false, error: '未知操作' };
    }
    try {
      await market.setIndexes(next);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    return { ok: true, sources: next, added, removed };
  };

  /**
   * The portable description of this machine's setup: settings plus the exact
   * install spec of every plugin, so another device can rebuild it.
   */
  const buildExportDocument = () => ({
    format: 'dsh-updater/sync',
    version: 1,
    exportedAt: Date.now(),
    settings: readSettings(),
    plugins: (report.plugins ?? []).map((row) => ({
      name: row.name,
      version: row.from,
      spec: safeSpec(row.spec || row.name),
      /** Portable source, so file:-installed plugins can still move to another device. */
      remote: row.remote ? { ...row.remote, spec: safeSpec(row.remote.spec) } : null,
      category: row.category,
      enabled: row.enabled !== false,
      platform: platformMeta(readManifest(row.name)),
    })),
  });

  /**
   * Apply another device's document: settings first, then every plugin this
   * profile lacks. Existing plugins are reported, never downgraded — importing
   * must not quietly break a machine that is already newer.
   */
  const runImport = async (document) => {
    const manager = ctx.get('pluginManager');
    if (
      inFlight ||
      actionInFlight ||
      sourceReadInProgress ||
      (report.upgradeAll && report.upgradeAll.running) ||
      (report.sync && report.sync.running) ||
      (report.accountSync && report.accountSync.running) ||
      packagesBusy
    ) {
      return false;
    }
    if (!beginPackages()) return false;
    report.sync = { running: true, startedAt: Date.now(), finishedAt: null, items: [], error: null };
    try {
      if (!manager) throw new Error('插件管理服务不可用');
      if (!document || typeof document !== 'object') {
        throw new Error('文件内容不是有效的配置文档');
      }
      if (document.format !== 'dsh-updater/sync') {
        // A settings file sits in the same directory as the export; accept it
        // rather than telling the user their own file is wrong.
        const looksLikeSettings =
          'autoCheck' in document ||
          'intervalMinutes' in document ||
          'autoUpdate' in document ||
          'checkOnStartup' in document;
        if (looksLikeSettings) {
          report.settings = writeSettings(document);
          if (typeof reschedule === 'function') reschedule();
          report.sync.settingsOnly = true;
          return;
        }
        throw new Error(
          '这个文件不是更新器导出的同步配置（缺少 format: dsh-updater/sync）。面板里的同步已改为「从账号同步」，请用那个入口。',
        );
      }
      if (document.settings) {
        report.settings = writeSettings(document.settings);
        if (typeof reschedule === 'function') reschedule();
      }
      const bundles = await manager.listBundles();
      const installed = new Map(bundles.map((item) => [item.name, item]));
      const plugins = Array.isArray(document.plugins) ? document.plugins : [];
      for (const plugin of plugins) {
        const name = String(plugin && plugin.name ? plugin.name : '');
        if (!name) continue;
        const current = installed.get(name);
        if (current) {
          report.sync.items.push({
            name,
            status: 'present',
            version: current.version ?? null,
            wanted: plugin.version ?? null,
          });
          continue;
        }
        const spec = String(plugin.spec ?? '');
        const remote = plugin.remote && typeof plugin.remote === 'object' && typeof plugin.remote.spec === 'string'
          ? { spec: plugin.remote.spec, kind: plugin.remote.kind }
          : null;
        // Only a registry, npm alias, Git, or archive URL may cross a device
        // boundary. Use one anchored validator so `pkg@file:` cannot sneak in.
        const normalizedSpec = portableInstallSpec(name, remote, spec);
        if (!normalizedSpec) {
          report.sync.items.push({ name, status: 'manual', reason: 'local-path' });
          continue;
        }
        try {
          const result = await manager.installBundle(normalizedSpec);
          const application = result && result.application;
          report.sync.items.push({
            name,
            status: application === 'applied' ? 'installed' : 'failed',
            reason:
              application === 'applied'
                ? null
                : result && result.error
                  ? result.error.diagnostic || result.error.code
                  : application || 'unknown',
          });
        } catch (error) {
          report.sync.items.push({ name, status: 'failed', reason: messageOf(error) });
        }
      }
    } catch (error) {
      if (!report.sync) report.sync = { items: [] };
      report.sync.error = messageOf(error);
    } finally {
      report.sync.running = false;
      report.sync.finishedAt = Date.now();
      endPackages();
      drainPendingWork();
    }
  };

  /**
   * Upgrade every row that already has a known newer version, one at a time so
   * two package-manager runs never collide. The panel follows `upgradeAll`.
   */
  // Cooperative, never a forced kill: pnpm may be replacing files or running a
  // rollback, so a request only stops the loop before the NEXT plugin.
  let batchCancelRequested = false;
  const runUpgradeAll = async () => {
    const manager = ctx.get('pluginManager');
    if (
      inFlight ||
      actionInFlight ||
      sourceReadInProgress ||
      (report.upgradeAll && report.upgradeAll.running) ||
      (report.sync && report.sync.running) ||
      (report.accountSync && report.accountSync.running) ||
      packagesBusy
    ) {
      return false;
    }
    if (!manager) {
      report.upgradeAll = { running: false, items: [], error: '插件管理服务不可用' };
      return false;
    }
    const targets = (report.plugins ?? []).filter(
      (row) =>
        row.name !== SELF_NAME &&
        row.to &&
        row.to !== row.from &&
        row.note !== 'version-ignored' &&
        row.note !== 'incompatible-host',
    );
    if (!beginPackages()) return false;
    batchCancelRequested = false;
    report.upgradeAll = {
      running: true,
      startedAt: Date.now(),
      finishedAt: null,
      total: targets.length,
      items: [],
      error: null,
      current: null,
      cancelRequested: false,
      cancelled: false,
    };
    try {
      let bundles = [];
      try {
        bundles = await manager.listBundles();
      } catch {
        bundles = [];
      }
      for (const row of targets) {
        if (batchCancelRequested) break;
        report.upgradeAll.current = row.name;
        let checkpoint = null;
        let bundle = null;
        const item = {
          name: row.name,
          from: row.from,
          to: row.to,
          status: 'failed',
          reason: null,
        };
        const recover = async () => {
          if (!checkpoint) return;
          item.checkpointId = checkpoint.id;
          try {
            const recovery = await restorePoint(manager, row.name, checkpoint, bundle);
            item.restored = recovery.ok === true;
            item.restoreMode = recovery.mode ?? null;
            item.restartRequired = recovery.restartRequired === true;
            row.restorePoints = await restorePointsFor(row.name).catch(() => row.restorePoints ?? []);
            row.status = 'failed';
            row.note = recovery.ok ? 'update-failed-restored' : 'recovery-needed';
            if (!recovery.ok) {
              pushError('recovery', `${row.name}@${checkpoint.from}`, recovery.error || '恢复失败');
            }
          } catch (recoveryError) {
            item.restored = false;
            row.status = 'failed';
            row.note = 'recovery-needed';
            pushError('recovery', `${row.name}@${checkpoint.from}`, recoveryError);
          }
        };
        try {
          bundle = bundles.find((candidate) => candidate.name === row.name) ?? {
            name: row.name,
            source: row.spec,
          };
          let result;
          let installedVersion = row.to;
          const release = String(row.source ?? '').startsWith('github:');
          try {
            checkpoint = await makeCheckpoint(bundle, row.to, 'update', release);
          } catch (error) {
            row.status = 'failed';
            row.note = 'checkpoint-failed';
            item.reason = `无法创建恢复点：${messageOf(error)}`;
            report.upgradeAll.items.push(item);
            pushError('checkpoint', row.name, error);
            continue;
          }
          if (release) {
            // Same release path as a single upgrade: local bundles use the
            // published tarball, never the registry.
            const [owner, repo] = String(row.source).slice('github:'.length).split('/');
            const released = await installGithubRelease(manager, row.name, owner, repo);
            installedVersion = released.tag;
            result = released.done ? { result: released.done } : null;
          } else {
            const replacement = replacementInstallSpec(bundle, row.to);
            if (replacement) {
              const outcome = await reinstallBundleVersion(manager, row.name, bundle, replacement);
              result = { result: outcome.result };
            } else {
              result = await manager.updateBundle(row.name, row.to);
            }
          }
          const application = result && result.result ? result.result.application : null;
          const error = result && result.result ? result.result.error : null;
          if (row) {
            if (!row.to) row.to = installedVersion;
            const priorStatus = row.status;
            if (await applyIncompatibleUpdate(row, result, row.name)) {
              item.to = row.to ?? installedVersion;
              item.status = 'skipped';
              item.reason = 'incompatible-host';
              moveRowBucket(priorStatus, 'skipped');
              row.restorePoints = await restorePointsFor(row.name).catch(() => row.restorePoints ?? []);
              report.upgradeAll.items.push(item);
              continue;
            }
          }
          const failed = application === 'failed' || application === 'cancelled' || Boolean(error);
          item.to = installedVersion;
          item.status = failed ? 'failed' : 'updated';
          item.reason = failed
            ? changeFailureText(
                { application, error: error ?? null },
                application === 'cancelled' ? '更新被宿主取消，未完成应用' : 'update failed',
              )
            : null;
          if (failed) {
            pushError('update', row.name, item.reason);
            report.upgradeAll.items.push(item);
            await recover();
          } else {
            // Reflect the installed version at once, so the row no longer offers an
            // upgrade that already happened while the reload banner is on screen.
            settleUpdatedRow(row.name, installedVersion, application, {
              bundle,
              release,
              checkpointId: checkpoint.id,
            });
            item.checkpointId = checkpoint.id;
            row.restorePoints = await restorePointsFor(row.name).catch(() => row.restorePoints ?? []);
            report.upgradeAll.items.push(item);
          }
        } catch (error) {
          item.status = 'failed';
          item.reason = messageOf(error);
          pushError('update', row.name, error);
          report.upgradeAll.items.push(item);
          await recover();
        }
      }
    } finally {
      report.upgradeAll.running = false;
      report.upgradeAll.current = null;
      report.upgradeAll.cancelRequested = batchCancelRequested;
      report.upgradeAll.cancelled = batchCancelRequested && report.upgradeAll.items.length < targets.length;
      report.upgradeAll.finishedAt = Date.now();
      batchCancelRequested = false;
      endPackages();
      drainPendingWork();
    }
  };

  // ---------------------------------------------------------- account sync --

  /** The account key used to separate snapshots; never a credential. */
  const accountKey = async () => {
    const account = await readAccount(ctx);
    return { account, key: account.userId || account.deviceId || 'anonymous' };
  };

  /** Account identity plus what this account's snapshot currently holds. */
  const accountStatus = async () => {
    const { account, key } = await accountKey();
    const root = syncRoot();
    let snapshot = { exists: false, savedAt: null, count: 0 };
    try {
      const parsed = readJsonWithBackup(accountSnapshotFile(key));
      if (!parsed || typeof parsed !== 'object') throw new Error('没有可用快照');
      snapshot = {
        exists: true,
        savedAt: parsed.exportedAt ?? null,
        count: Array.isArray(parsed.plugins) ? parsed.plugins.length : 0,
      };
    } catch {
      /* no snapshot yet */
    }
    return {
      ok: true,
      account,
      key,
      root,
      syncedFolder: detectSyncedFolder(root),
      snapshot,
    };
  };

  /** Write this machine's plugin list and settings into the account snapshot. */
  const saveAccountSnapshot = async () => {
    const { account, key } = await accountKey();
    const document = {
      format: 'dsh-updater/sync',
      version: 2,
      exportedAt: Date.now(),
      account: { userId: account.userId, deviceId: account.deviceId },
      settings: readSettings(),
      plugins: (report.plugins ?? [])
        .filter((row) => row.name !== SELF_NAME)
        .map((row) => ({
          name: row.name,
          version: row.from,
          spec: safeSpec(row.spec || row.name),
          /** The portable source another device can install from. */
          remote: row.remote
            ? { ...row.remote, spec: safeSpec(row.remote.spec) }
            : null,
          category: row.category,
          enabled: row.enabled !== false,
          platform: platformMeta(readManifest(row.name)),
        })),
    };
    try {
      const target = accountSnapshotFile(key);
      writeTextAtomic(target, `${JSON.stringify(document, null, 2)}\n`);
    } catch (error) {
      return { ok: false, error: messageOf(error) };
    }
    return { ok: true, savedAt: document.exportedAt, count: document.plugins.length, key };
  };

  /**
   * Compare the account snapshot with this machine, for the device that asks.
   * A plugin the snapshot declares as desktop-only is marked incompatible here
   * instead of being silently installed on a phone.
   */
  const previewAccount = async (device) => {
    const { account, key } = await accountKey();
    let document;
    try {
      document = readJsonWithBackup(accountSnapshotFile(key));
      if (!document || typeof document !== 'object') throw new Error('快照为空或已损坏');
    } catch (error) {
      return { ok: false, error: `这个账号还没有可用的插件快照（${messageOf(error)}）` };
    }
    const manager = ctx.get('pluginManager');
    let bundles = [];
    if (manager) {
      try {
        bundles = await manager.listBundles();
      } catch {
        bundles = [];
      }
    }
    const installed = new Map(bundles.map((item) => [item.name, item]));
    const items = (Array.isArray(document.plugins) ? document.plugins : [])
      .filter((plugin) => plugin && typeof plugin === 'object' && !Array.isArray(plugin))
      .map((plugin) => {
      const name = String(plugin.name ?? '');
      const current = installed.get(name);
      const meta = plugin.platform ?? platformMeta(readManifest(name));
      const support = platformSupport(meta, device);
      const spec = String(plugin.spec ?? name);
      const remote = plugin.remote && plugin.remote.spec ? plugin.remote : null;
      const displaySpec = remote ? String(remote.spec) : spec;
      const kind = remote ? String(remote.kind || sourceKind(displaySpec)) : sourceKind(spec);
      const installSpec = portableInstallSpec(name, remote, spec);
      return {
        name,
        version: plugin.version ?? null,
        spec,
        displaySpec,
        kind,
        portable: Boolean(installSpec),
        installSpec,
        installed: Boolean(current),
        installedVersion: current ? current.version ?? null : null,
        compatible: support.compatible,
        compatReason: support.reason,
        local: /^(file|link):/i.test(spec),
        installable: installableSpec(spec),
        newest: (() => {
          const row = (report.plugins ?? []).find((entry) => entry.name === name);
          return row && row.to ? row.to : null;
        })(),
      };
    });
    return { ok: true, account, key, savedAt: document.exportedAt ?? null, device, items };
  };

  /** Install the snapshot plugins the user selected, skipping incompatible ones. */
  const applyAccount = async (names, device) => {
    const manager = ctx.get('pluginManager');
    const wanted = Array.isArray(names) ? names.map(String) : [];
    if (
      inFlight ||
      actionInFlight ||
      sourceReadInProgress ||
      (report.upgradeAll && report.upgradeAll.running) ||
      (report.sync && report.sync.running) ||
      (report.accountSync && report.accountSync.running) ||
      packagesBusy
    ) {
      return false;
    }
    if (!beginPackages()) return false;
    report.accountSync = {
      running: true,
      startedAt: Date.now(),
      finishedAt: null,
      total: wanted.length,
      items: [],
      error: null,
    };
    try {
      if (!manager) throw new Error('插件管理服务不可用');
      const preview = await previewAccount(device);
      if (!preview.ok) throw new Error(preview.error);
      const selected = preview.items.filter((item) => wanted.includes(item.name));
      for (const item of selected) {
        if (!item.compatible) {
          report.accountSync.items.push({
            name: item.name,
            status: 'skipped',
            reason: `当前设备不支持：${item.compatReason}`,
          });
          continue;
        }
        if (item.installed) {
          report.accountSync.items.push({ name: item.name, status: 'present' });
          continue;
        }
        if (!item.portable || !item.installSpec) {
          report.accountSync.items.push({
            name: item.name,
            status: 'manual',
            reason: '没有可远程安装的源，需要手动拷贝',
          });
          continue;
        }
        try {
          const result = await manager.installBundle(item.installSpec);
          const application = result && result.application;
          report.accountSync.items.push({
            name: item.name,
            status: application === 'applied' ? 'installed' : 'failed',
            reason:
              application === 'applied'
                ? null
                : result && result.error
                  ? result.error.diagnostic || result.error.code
                  : application || 'unknown',
          });
        } catch (error) {
          report.accountSync.items.push({ name: item.name, status: 'failed', reason: messageOf(error) });
        }
      }
    } catch (error) {
      report.accountSync.error = messageOf(error);
    } finally {
      report.accountSync.running = false;
      report.accountSync.finishedAt = Date.now();
      endPackages();
      drainPendingWork();
    }
  };

  // Routes live on the browser carrier: without `webServer` this plugin keeps
  // scheduling checks, it just has no panel to answer.
  //
  // DSH 0.2.3 replaced `connection.requestRejection` with `connection.admit`,
  // and `admit` reads the authentication service internally. Reading it from
  // this plugin's own context (which declares `webServer`, not authentication)
  // makes that call throw, and the fence turns any throw into 403. DSH 0.4
  // names the service `connection:authentication` and keeps the dotted name
  // only as a transition alias. Pick the key by runtime capability: injecting
  // both would leave the scope waiting forever on a Host without the alias.
  let gateCtx;
  let authServiceKey = 'connection.authentication';
  try {
    if (ctx.get('connection:authentication')) authServiceKey = 'connection:authentication';
  } catch {
    /* Keep the legacy service name when probing is unavailable. */
  }
  const gateScope = ctx.inject(['connection', authServiceKey], (loginCtx) => {
    gateCtx = loginCtx;
    return () => {
      if (gateCtx === loginCtx) gateCtx = undefined;
    };
  });
  ctx.effect(() => () => {
    // The scoped fiber held the only declaration that made `admit` readable;
    // keeping it alive after the route source is pulled back would leave a
    // dependency on a host that may never provide it.
    void Promise.resolve(gateScope && gateScope.dispose ? gateScope.dispose() : undefined).catch(() => {});
    gateCtx = undefined;
  });

  ctx.inject(['webServer'], (host) => {
    host.effect(() => {
      const removeStatus = host.webServer.register({
        kind: 'exact',
        path: STATUS_PATH,
        handler: (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'GET') {
            writeJson(response, 405, { ok: false, error: 'GET only' });
            return;
          }
          try {
            writeJson(response, 200, { ok: true, report: snapshot() });
          } catch (error) {
            // A throw here used to drop the socket (the panel showed a bare
            // "load failed"); answer with the actual reason instead.
            pushError('route', STATUS_PATH, error, null, { severity: 'error' });
            writeJson(response, 500, { ok: false, error: 'report unavailable', detail: messageOf(error) });
          }
        },
      });
      const removeCheck = host.webServer.register({
        kind: 'exact',
        path: CHECK_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          // A cycle can outlive one request: answer with the snapshot either way and
          // let the panel follow the rest by polling, instead of holding the socket.
          const pending = check('panel').catch(() => {});
          // If the cycle was queued behind a mutation, answer immediately; the
          // panel already has the mutation's live report and polls for the
          // queued refresh instead of holding this request for the whole batch.
          const queuedBehindMutation = actionInFlight || packagesBusy || Boolean(report.upgradeAll && report.upgradeAll.running);
          if (!queuedBehindMutation) {
            await Promise.race([
              pending,
              new Promise((resolve) => setTimeout(resolve, ROUTE_WAIT_MS)),
            ]);
          }
          writeJson(response, 200, { ok: true, report: snapshot() });
        },
      });
      const removeRetrySources = host.webServer.register({
        kind: 'exact',
        path: RETRY_SOURCES_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          // Answer at once: an unreachable index costs tens of seconds of connect
          // timeouts, so the panel follows the outcome by polling instead. If a
          // check/install is busy, retrySources marks itself pending and the
          // operation drain runs it before any queued full cycle.
          void retrySources().catch(() => {});
          writeJson(response, 202, { ok: true, report: snapshot() });
        },
      });
      const removeSettings = host.webServer.register({
        kind: 'exact',
        path: SETTINGS_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          try {
            const saved = writeSettings(body);
            report.settings = saved;
            if (typeof reschedule === 'function') reschedule();
            writeJson(response, 200, { ok: true, settings: saved, report: snapshot() });
          } catch (error) {
            writeJson(response, 500, { ok: false, error: messageOf(error), report: snapshot() });
          }
        },
      });
      const removeAction = host.webServer.register({
        kind: 'exact',
        path: ACTION_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          const name = typeof body.name === 'string' ? body.name : '';
          const action = typeof body.action === 'string' ? body.action : '';
          if (!name || !action) {
            writeJson(response, 400, { ok: false, error: 'name and action are required' });
            return;
          }
          let outcome;
          try {
            if (action === 'ignore-version' || action === 'restore-version') {
              outcome = setVersionIgnored(name, body.version, action === 'ignore-version');
            } else if (action === 'ignore-unverified' || action === 'restore-unverified') {
              outcome = setUnverifiedIgnored(name, body.version, action === 'ignore-unverified');
            } else {
              outcome = await runAction(name, action, { version: body.version, id: body.id, force: body.force === true });
            }
          } catch (error) {
            outcome = { ok: false, error: messageOf(error) };
          }
          report.lastAction = { name, action, at: Date.now(), ...outcome };
          writeJson(response, 200, { ok: true, action: report.lastAction, report: snapshot() });
        },
      });
      const removeSync = host.webServer.register({
        kind: 'exact',
        path: EXPORT_PATH,
        handler: (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'GET') {
            writeJson(response, 405, { ok: false, error: 'GET only' });
            return;
          }
          const document = buildExportDocument();
          let path = null;
          try {
            path = join(profileRoot(), 'dsh-updater-export.json');
            writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
          } catch {
            path = null;
          }
          writeJson(response, 200, { ok: true, document, path });
        },
      });
      const removeImport = host.webServer.register({
        kind: 'exact',
        path: IMPORT_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          if (report.sync && report.sync.running) {
            writeJson(response, 200, { ok: true, report: snapshot() });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          if (report.sync && report.sync.running) {
            writeJson(response, 200, { ok: true, report: snapshot() });
            return;
          }
          if (
            inFlight ||
            actionInFlight ||
            packagesBusy ||
            sourceReadInProgress ||
            (report.upgradeAll && report.upgradeAll.running) ||
            (report.accountSync && report.accountSync.running)
          ) {
            writeJson(response, 409, { ok: false, error: '另一个安装或检查任务正在进行，请稍候再试', report: snapshot() });
            return;
          }
          // Installing plugins can take minutes, so answer at once and let the
          // panel follow `sync.items` through the status route.
          void runImport(body && body.document);
          writeJson(response, 202, { ok: true, report: snapshot() });
        },
      });
      const removeSources = host.webServer.register({
        kind: 'exact',
        path: SOURCES_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          const outcome = await manageSources(body.action, body.url, body.urls);
          if (outcome.ok) {
            // Re-read the changed list in the background; answer immediately.
            void retrySources().catch(() => {});
          }
          writeJson(response, outcome.ok ? 202 : 400, {
            ...outcome,
            report: snapshot(),
          });
        },
      });
      const removeOpen = host.webServer.register({
        kind: 'exact',
        path: OPEN_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          if (!revealAllowed(body.path, await revealRoots(host.get('pluginManager')))) {
            writeJson(response, 403, {
              ok: false,
              error: 'path is outside the places this panel may open',
            });
            return;
          }
          writeJson(response, 200, revealPath(body.path));
        },
      });
      const removeUpgradeAll = host.webServer.register({
        kind: 'exact',
        path: UPGRADE_ALL_PATH,
        handler: (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          if (report.upgradeAll && report.upgradeAll.running) {
            writeJson(response, 200, { ok: true, report: snapshot() });
            return;
          }
          if (
            inFlight ||
            actionInFlight ||
            packagesBusy ||
            sourceReadInProgress ||
            (report.sync && report.sync.running) ||
            (report.accountSync && report.accountSync.running)
          ) {
            writeJson(response, 409, { ok: false, error: '正在检查插件或处理其他安装任务，请稍候再试', report: snapshot() });
            return;
          }
          void runUpgradeAll();
          writeJson(response, 202, { ok: true, report: snapshot() });
        },
      });
      const removeUpgradeAllCancel = host.webServer.register({
        kind: 'exact',
        path: UPGRADE_ALL_CANCEL_PATH,
        handler: (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          const batch = report.upgradeAll;
          if (!batch || !batch.running) {
            writeJson(response, 409, { ok: false, error: '当前没有正在进行的批量升级', report: snapshot() });
            return;
          }
          batchCancelRequested = true;
          batch.cancelRequested = true;
          // The current package operation is not interrupted. It finishes (or
          // recovers) and the loop stops before selecting the next plugin.
          writeJson(response, 202, { ok: true, cancelling: true, report: snapshot() });
        },
      });
      const removeAccount = host.webServer.register({
        kind: 'exact',
        path: ACCOUNT_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'GET') {
            writeJson(response, 405, { ok: false, error: 'GET only' });
            return;
          }
          writeJson(response, 200, await accountStatus());
        },
      });
      const removeAccountSave = host.webServer.register({
        kind: 'exact',
        path: ACCOUNT_SAVE_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          writeJson(response, 200, await saveAccountSnapshot());
        },
      });
      const removeAccountPreview = host.webServer.register({
        kind: 'exact',
        path: ACCOUNT_PREVIEW_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'GET') {
            writeJson(response, 405, { ok: false, error: 'GET only' });
            return;
          }
          let device = 'desktop';
          try {
            const query = String(request.url ?? '').split('?')[1] ?? '';
            if (new URLSearchParams(query).get('device') === 'mobile') device = 'mobile';
          } catch {
            device = 'desktop';
          }
          writeJson(response, 200, await previewAccount(device));
        },
      });
      const removeAccountApply = host.webServer.register({
        kind: 'exact',
        path: ACCOUNT_APPLY_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          if (report.accountSync && report.accountSync.running) {
            writeJson(response, 200, { ok: true, report: snapshot() });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          if (report.accountSync && report.accountSync.running) {
            writeJson(response, 200, { ok: true, report: snapshot() });
            return;
          }
          if (
            inFlight ||
            actionInFlight ||
            packagesBusy ||
            sourceReadInProgress ||
            (report.upgradeAll && report.upgradeAll.running) ||
            (report.sync && report.sync.running)
          ) {
            writeJson(response, 409, { ok: false, error: '另一个安装或检查任务正在进行，请稍候再试', report: snapshot() });
            return;
          }
          void applyAccount(body.names, body.device === 'mobile' ? 'mobile' : 'desktop');
          writeJson(response, 202, { ok: true, report: snapshot() });
        },
      });
      const removeAck = host.webServer.register({
        kind: 'exact',
        path: ACK_PATH,
        handler: async (request, response) => {
          if (!authorize(gateCtx ?? host, request, response)) return;
          if (request.method !== 'POST') {
            writeJson(response, 405, { ok: false, error: 'POST only' });
            return;
          }
          const body = await readBody(request);
          if (rejectInvalidBody(response, body)) return;
          const outcome = acknowledge(body);
          writeJson(response, outcome.ok ? 200 : 400, { ...outcome, report: snapshot() });
        },
      });
      return () => {
        removeStatus();
        removeCheck();
        removeRetrySources();
        removeSettings();
        removeAction();
        removeSync();
        removeImport();
        removeSources();
        removeOpen();
        removeUpgradeAll();
        removeUpgradeAllCancel();
        removeAccount();
        removeAccountSave();
        removeAccountPreview();
        removeAccountApply();
        removeAck();
      };
    }, 'updater routes');
  });

  ctx.effect(() => {
    let timer = null;
    let first = null;
    let firstAt = null;
    let stopped = false;
    const publishSchedule = (patch) => {
      report.runtime.schedule = { ...(report.runtime.schedule ?? {}), ...patch };
    };
    /** (Re)arm the repeating background check from the saved settings. */
    const arm = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (stopped) return;
      const settings = readSettings();
      report.settings = settings;
      // A startup check only exists while its one-shot timer is still pending.
      // Publish that truth too, so the panel never shows a stale countdown.
      if (!settings.autoCheck || !settings.checkOnStartup || first === null) {
        publishSchedule({ checkOnStartup: false, nextStartupAt: null });
      } else {
        publishSchedule({ checkOnStartup: true, nextStartupAt: firstAt });
      }
      if (!settings.autoCheck) {
        publishSchedule({ autoCheck: false, intervalMinutes: settings.intervalMinutes, nextCheckAt: null });
        return;
      }
      const delay = settings.intervalMinutes * 60_000;
      publishSchedule({
        autoCheck: true,
        intervalMinutes: settings.intervalMinutes,
        nextCheckAt: Date.now() + delay,
      });
      timer = setTimeout(() => {
        timer = null;
        if (stopped) return;
        publishSchedule({ nextCheckAt: null, lastTriggerAt: Date.now() });
        // Re-arm only after the cycle (including any installs) settles. A slow
        // check therefore cannot overlap the next one or silently push it out.
        void checkInBackground('interval').finally(() => {
          if (!stopped) arm();
        });
      }, delay);
      if (typeof timer.unref === 'function') timer.unref();
    };
    const initial = readSettings();
    report.settings = initial;
    firstAt = Date.now() + STARTUP_DELAY_MS;
    first = setTimeout(() => {
      first = null;
      firstAt = null;
      if (stopped) return;
      const settings = readSettings();
      publishSchedule({ checkOnStartup: false, nextStartupAt: null });
      if (!settings.autoCheck || !settings.checkOnStartup) return;
      publishSchedule({ lastTriggerAt: Date.now() });
      void checkInBackground('startup').finally(() => {
        if (!stopped) arm();
      });
    }, STARTUP_DELAY_MS);
    arm();
    reschedule = arm;
    return () => {
      stopped = true;
      reschedule = null;
      if (first) clearTimeout(first);
      if (timer) clearTimeout(timer);
      if (silentSourceRetry) clearTimeout(silentSourceRetry);
      if (silentGithubRetry) clearTimeout(silentGithubRetry);
      silentSourceRetry = null;
      silentGithubRetry = null;
      report.runtime.schedule = null;
    };
  }, 'updater schedule');
}

/** Exported for tests and for a future tool surface. */
export const internals = {
  compareVersions,
  parseVersion,
  snapshot,
  runOnce,
  categorize,
  buildLinks,
  resolveRemoteSpec,
  sourceKind,
  revealRoots,
  revealAllowed,
  probeCapabilities,
  harnessVersion,
  requiredHostRange,
  restorePoint,
  npmArchiveSource,
  replacementInstallSpec,
  rollbackSourceInfo,
  installableSpec,
  portableInstallSpec,
  trustedReleaseUrl,
  fetchTrustedRelease,
};
