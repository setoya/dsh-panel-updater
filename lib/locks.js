import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The package mutation lock is shared by every entry point of this Host —
 * a single action, the upgrade-all batch, sync/account imports and the
 * background update cycle. It must outlive a re-evaluation of this module
 * (HMR reloads the plugin graph), so the state lives on globalThis rather
 * than in a module binding.
 *
 * Every grant carries a token that is also stored in the async execution
 * context. `endPackages()` only releases the lease its own flow acquired, so
 * a stale `finally` from a finished flow can never unlock (or steal) a lock
 * that belongs to a newer operation. The lock is re-entrant for the holder:
 * read-only phases take no lease, while each install takes one around the
 * mutation, and nested leases in the same flow simply share the token.
 */
const LOCK_KEY = Symbol.for('dsh-panel-updater.package-lock');
const holder = new AsyncLocalStorage();

function lockState() {
  let state = globalThis[LOCK_KEY];
  if (!state || typeof state !== 'object') {
    state = { token: null, task: null, since: null, depth: 0, id: 0 };
    globalThis[LOCK_KEY] = state;
  }
  return state;
}

/**
 * Try to take the process-wide package mutation lock for one task.
 * @param task - short label for diagnostics / busy responses.
 * @returns a truthy lease token, or null when another task owns the lock.
 */
export function beginPackages(task = 'packages') {
  const state = lockState();
  const own = holder.getStore();
  if (state.token && own && own === state.token) {
    state.depth = (state.depth ?? 1) + 1;
    return state.token;
  }
  if (state.token) return null;
  state.id = (state.id ?? 0) + 1;
  state.token = { id: state.id, task: String(task || 'packages'), at: Date.now() };
  state.task = state.token.task;
  state.since = state.token.at;
  state.depth = 1;
  holder.enterWith(state.token);
  return state.token;
}

/**
 * Release one lease. Only the flow that owns the token may release it: a call
 * with no token releases only when the current async context holds the active
 * lease (legacy callers); a stale token or a missing one is ignored.
 * @param lease - token returned by beginPackages for this flow.
 */
export function endPackages(lease) {
  const state = lockState();
  if (!state.token) return false;
  const own = lease ?? holder.getStore();
  if (own !== state.token) return false;
  if ((state.depth ?? 1) > 1) {
    state.depth -= 1;
    return true;
  }
  state.token = null;
  state.task = null;
  state.since = null;
  state.depth = 0;
  return true;
}

/** Read the process-wide package mutation lock. */
export function packagesInUse() {
  return Boolean(lockState().token);
}

/** Who currently owns the package lock (task label and acquisition time). */
export function packagesOwner() {
  const state = lockState();
  return state.token ? { task: state.task, since: state.since } : null;
}
