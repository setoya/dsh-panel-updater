import { report, pushError } from './report.js';
import { backgroundScope } from './http.js';
import { packagesInUse } from './locks.js';
import { githubReleaseCache } from './release.js';
import { readSources } from './market.js';
import { runOnce } from './engine.js';

const ACTIVATION_REGISTRY = Symbol.for('dsh-panel-updater.activations');
const REGISTRY_DRAINING = Symbol.for('dsh-panel-updater.activations.draining');

/**
 * All live activation instances in this process. A Symbol.for key survives
 * HMR/module re-evaluation, so the old instance that releases the package
 * lock can wake a queued check on the new instance (and vice versa). Each
 * instance removes itself through ctx.effect when its source is unloaded.
 */
function activationRegistry() {
  let registry = globalThis[ACTIVATION_REGISTRY];
  if (!(registry instanceof Set)) {
    registry = new Set();
    Object.defineProperty(globalThis, ACTIVATION_REGISTRY, {
      value: registry,
      configurable: true,
      enumerable: false,
      writable: false,
    });
  }
  return registry;
}

/**
 * Per-apply activation state. Nothing here is shared between activations; the
 * process-wide report, settings cache and package lock live in their own modules.
 */
export function createActivation(ctx) {
  const A = {
    inFlight: null,
    /** A source re-read asked for while one was already running. */
    retryPending: false,
    sourceReadInProgress: false,
    /** Re-armed whenever the user saves new settings. */
    reschedule: null,
    silentSourceRetry: null,
    silentGithubRetry: null,
    actionInFlight: false,
    restarting: false,
    queuedCheck: null,
    batchCancelRequested: false,
  };

/**
 * One delayed, silent re-read after an unreachable source. The index answers
 * intermittently, so a single timeout should not be the last word; this runs
 * at most once per cycle and never reports a new warning of its own.
 */
A.queueSilentSourceRetry = () => {
  if (A.silentSourceRetry) return;
  A.silentSourceRetry = setTimeout(() => {
    A.silentSourceRetry = null;
    const unreachable = (report.sources ?? []).filter((row) => !row.reachable);
    if (unreachable.length === 0) return;
    // The timer fired while another operation owns the report. Keep the
    // request instead of dropping it: drainPendingWork runs it as soon as the
    // lock is released (retryPending has priority over a queued full check).
    if (
      A.inFlight ||
      A.actionInFlight ||
      packagesInUse() ||
      A.sourceReadInProgress ||
      (report.upgradeAll && report.upgradeAll.running) ||
      Boolean(report.sync && report.sync.running)
    ) {
      A.retryPending = true;
      A.drainPendingWork();
      return;
    }
    void A.retrySources().catch(() => {});
  }, 45_000);
  if (typeof A.silentSourceRetry.unref === 'function') A.silentSourceRetry.unref();
};

/**
 * One delayed retry when a GitHub release look-up could not read the API and
 * fell back to the release page in vain. Waits for the quota window to reopen
 * instead of leaving "will retry later" as an unkept promise.
 */
A.queueGithubRetry = () => {
  if (A.silentGithubRetry) return;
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
  A.silentGithubRetry = setTimeout(() => {
    A.silentGithubRetry = null;
    if ((report.plugins ?? []).some((row) => row.note === 'github-rate-limited')) {
      // check() joins a running cycle or queues behind a mutation; it never
      // stacks another cycle and never loses this retry.
      void A.checkInBackground('github-retry');
    }
  }, wait);
  if (typeof A.silentGithubRetry.unref === 'function') A.silentGithubRetry.unref();
};

/**
 * Run one cycle, joining the cycle already running instead of stacking another.
 * @param trigger - what started it.
 * @param options - `allowUpdate: false` forces a read-only pass.
 */
A.queueCheckAfterBusy = (trigger, options = {}) => {
  const next = options && typeof options === 'object' ? options : {};
  if (!A.queuedCheck) {
    let resolve;
    let reject;
    const promise = new Promise((done, failed) => { resolve = done; reject = failed; });
    // All callers share this promise. Mark it handled for the runtime so a
    // caller that does not await it cannot raise an unhandled rejection, while
    // callers that do await it still observe the real failure.
    promise.catch(() => {});
    A.queuedCheck = { trigger, options: { ...next }, promise, resolve, reject };
  } else {
    // A queued cycle is a privilege union of every requester: once any caller
    // asked for a read-only pass (or explicit autoUpdate:false), a later
    // request must not widen it back into a write-capable run. Other options
    // still follow the latest request, as the trigger does.
    const previous = A.queuedCheck.options;
    const merged = { ...next };
    for (const key of ['allowUpdate', 'autoUpdate']) {
      const before = previous[key];
      const after = next[key];
      if (before === false || after === false) merged[key] = false;
      else if (before === true || after === true) merged[key] = true;
      else delete merged[key];
    }
    A.queuedCheck.options = merged;
    A.queuedCheck.trigger = trigger;
  }
  return A.queuedCheck.promise;
};
A.startQueuedCheck = () => {
  const queued = A.queuedCheck;
  if (!queued) return;
  A.queuedCheck = null;
  Promise.resolve()
    .then(() => A.check(queued.trigger, queued.options))
    .then(queued.resolve, queued.reject);
};
/**
 * Run this instance's deferred work. No broadcast here: the registry-wide
 * entry point below calls every active instance exactly once.
 */
A.drainOwnPendingWork = () => {
  if (
    A.inFlight ||
    A.actionInFlight ||
    packagesInUse() ||
    A.sourceReadInProgress ||
    (report.upgradeAll && report.upgradeAll.running) ||
    Boolean(report.sync && report.sync.running)
  ) {
    return;
  }
  // A source-only refresh is cheaper than a full cycle and must finish before
  // that queued cycle reads the same report/source tables.
  if (A.retryPending) {
    A.retryPending = false;
    void A.retrySources().catch(() => {});
    return;
  }
  A.startQueuedCheck();
};
A.drainPendingWork = () => {
  const registry = activationRegistry();
  // The marker lives on the shared registry, so duplicate module instances
  // created by HMR also see a drain already in progress and cannot recurse.
  if (registry[REGISTRY_DRAINING]) return;
  registry[REGISTRY_DRAINING] = true;
  try {
    for (const activation of [...registry]) {
      if (!activation || typeof activation.drainOwnPendingWork !== 'function') continue;
      try {
        activation.drainOwnPendingWork();
      } catch {
        /* One broken instance must not prevent the others from draining. */
      }
    }
  } finally {
    registry[REGISTRY_DRAINING] = false;
  }
};

A.check = (trigger, options = {}) => {
  if (A.inFlight) return A.queueCheckAfterBusy(trigger, options);
  // A mutation owns the current report while it changes rows. Never discard
  // the caller's request: queue it and run one fresh cycle as soon as the
  // mutation releases its package lock, so the panel never settles on stale
  // rows and concurrent status checks cannot reset a running operation.
  if (
    A.actionInFlight ||
    packagesInUse() ||
    A.sourceReadInProgress ||
    (report.upgradeAll && report.upgradeAll.running) ||
    Boolean(report.sync && report.sync.running)
  ) {
    return A.queueCheckAfterBusy(trigger, options);
  }
  A.inFlight = runOnce(ctx, trigger, { ...options }).finally(() => {
    A.inFlight = null;
    if ((report.sources ?? []).some((row) => !row.reachable)) A.queueSilentSourceRetry();
    if ((report.plugins ?? []).some((row) => row.note === 'github-rate-limited')) A.queueGithubRetry();
    A.drainPendingWork();
  });
  return A.inFlight;
};

/**
 * A scheduled cycle leaves the activation transaction first.
 * The capability is resolved per trigger: during `apply` the HMR service may
 * still be mounting, and its absence at that instant must not permanently
 * demote every later background cycle to read-only.
 */
A.checkInBackground = (trigger) => {
  const scope = backgroundScope(ctx);
  const inherited = scope.inherited();
  let started = null;
  scope.run(() => {
    started = A.check(trigger, { allowUpdate: scope.canInstall, inherited });
  });
  // The scheduler waits for this promise before arming the next interval, so
  // a slow cycle is measured from its finish rather than from its start.
  return Promise.resolve(started).catch(() => {});
};

/**
 * The cheap repair for an unreachable index: re-read every source and rebuild
 * only the source table, without re-querying the registry for twelve packages.
 * A full cycle is still what installs anything.
 */
A.retrySources = async () => {
  const market = ctx.get('pluginMarket');
  if (!market) {
    pushError('service', 'pluginMarket', 'the market service is unavailable in this profile');
    return;
  }
  // One re-read at a time. A second request (an added source followed by a
  // removed one) must still run afterwards, so it is queued, not dropped —
  // otherwise a stale warning from the removed source would never clear.
  if (
    A.sourceReadInProgress ||
    A.inFlight ||
    A.actionInFlight ||
    packagesInUse() ||
    (report.upgradeAll && report.upgradeAll.running) ||
    Boolean(report.sync && report.sync.running)
  ) {
    report.retryingSources = true;
    A.retryPending = true;
    return;
  }
  A.sourceReadInProgress = true;
  report.retryingSources = true;
  try {
    report.errors = report.errors.filter((row) => !String(row.stage ?? '').startsWith('source'));
    report.counts.warned = report.errors.filter((row) => row.severity === 'warning').length;
    report.counts.failed = report.errors.filter((row) => row.severity === 'error').length;
    report.lastRunFailed = report.counts.failed > 0;
    report.sources = [];
    await readSources(market);
  } finally {
    A.sourceReadInProgress = false;
    report.retryingSources = false;
    A.drainPendingWork();
  }
};

  A.dispose = () => {
    activationRegistry().delete(A);
    if (A.silentSourceRetry) {
      clearTimeout(A.silentSourceRetry);
      A.silentSourceRetry = null;
    }
    if (A.silentGithubRetry) {
      clearTimeout(A.silentGithubRetry);
      A.silentGithubRetry = null;
    }
  };

  activationRegistry().add(A);
  if (ctx && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => A.dispose());
    } catch {
      /* A.dispose still removes the registration when the Host calls it. */
    }
  }

  return A;
}
