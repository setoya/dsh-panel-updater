import { existsSync, statSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { messageOf } from './util.js';
import { profileRoot } from './paths.js';

/**
 * The facts `connection.admit` expects: headers, the socket, and an absolute
 * `url` — what the host's own webserver gate hands the same check. The incoming
 * request's `url` is only a path, so passing it straight to `admit` fails the
 * Host/Origin fence and every route answers 403.
 */
export function admissionFacts(request) {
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

export function authorize(ctx, request, response) {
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
export function backgroundScope(ctx) {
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
export function writeJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  response.end(text);
}

/** Collect a small JSON object body; invalid input settles with a marker. */
export function readBody(request) {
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

export function rejectInvalidBody(response, body) {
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
export async function revealRoots(manager) {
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
export function revealPath(target) {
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
