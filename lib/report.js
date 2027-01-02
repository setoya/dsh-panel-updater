import { BUILD, VERSION } from './constants.js';
import { messageOf, tail } from './util.js';
import { ignoreKey, readSettings } from './settings.js';

/** Latest report, kept across plugin reloads in this process. */
export const report = {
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
  runtime: { manager: false, market: false, build: BUILD, version: VERSION, hostVersion: null, capabilities: null, restart: false, restarting: false },
  settings: null,
  lastAction: null,
  sync: null,
  upgradeAll: null,
  accountSync: null,
  lastRunFailed: false,
  /** Outcome of the most recent self-update, recovered across HMR reloads. */
  selfUpdate: null,
};

/** Snapshot for the Client; a copy so route output cannot be mutated by readers. */
export function snapshot() {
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
export function resetReport(trigger) {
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
export function pushError(stage, target, message, detail, extra) {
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
