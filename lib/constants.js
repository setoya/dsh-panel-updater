import { readFileSync } from 'node:fs';

/** Route the Client reads the latest report from. */
export const STATUS_PATH = '/api/dsh-updater/status';
/** Route that runs one check-and-update cycle (POST). */
export const CHECK_PATH = '/api/dsh-updater/check';
/** Route that re-reads the plugin sources only (POST); cheap self-repair. */
export const RETRY_SOURCES_PATH = '/api/dsh-updater/retry-sources';
/** Route that saves the user's background-check settings (POST JSON). */
export const SETTINGS_PATH = '/api/dsh-updater/settings';
/** Route that runs one explicit per-plugin action (POST JSON). */
export const ACTION_PATH = '/api/dsh-updater/action';
/** Route that returns this machine's portable setup document. */
export const EXPORT_PATH = '/api/dsh-updater/export';
/** Route that applies another device's document (POST JSON). */
export const IMPORT_PATH = '/api/dsh-updater/import';
/** Route that adds or removes one plugin source (POST JSON). */
export const SOURCES_PATH = '/api/dsh-updater/sources';
/** Route that reveals a local plugin path in the system file manager (POST JSON). */
export const OPEN_PATH = '/api/dsh-updater/open';
/** Route that upgrades every row with a known newer version (POST). */
export const UPGRADE_ALL_PATH = '/api/dsh-updater/upgrade-all';
/** Cooperatively stop a batch after its in-flight package operation settles. */
export const UPGRADE_ALL_CANCEL_PATH = '/api/dsh-updater/upgrade-all/cancel';
/** Route that reports the signed-in account and the account snapshot state. */
export const ACCOUNT_PATH = '/api/dsh-updater/account';
/** Route that writes this machine's setup into the account snapshot (POST). */
export const ACCOUNT_SAVE_PATH = '/api/dsh-updater/account/save';
/** Route that compares the account snapshot with this machine (GET). */
export const ACCOUNT_PREVIEW_PATH = '/api/dsh-updater/account/preview';
/** Route that installs the selected snapshot plugins (POST JSON). */
export const ACCOUNT_APPLY_PATH = '/api/dsh-updater/account/apply';
/** Route that dismisses or restores reported problems (POST JSON). */
export const ACK_PATH = '/api/dsh-updater/ack';
/** Route that restarts the Electron desktop app after a deferred change (POST). */
export const RESTART_PATH = '/api/dsh-updater/restart';
/**
 * The updater can upgrade its own npm installation, but never a local link,
 * file or Git checkout. The Host's plugin manager owns the HMR hand-off and
 * restores the previous package if activation fails.
 */
export const SELF_NAME = 'dsh-panel-updater';
/** Delay before the first silent check after the Host starts. */
export const STARTUP_DELAY_MS = 8_000;
/** Repeat interval for silent checks. */
export const DEFAULT_INTERVAL_MS = 2 * 60 * 60 * 1000;
/** How many market entries one index page asks for. */
export const MARKET_PAGE_LIMIT = 100;
/** How many tries one index's first page gets before the source is called dead. */
export const SOURCE_ATTEMPTS = 3;
/** Backoff between those tries; a flaky connect timeout deserves a second look. */
export const SOURCE_RETRY_BACKOFF_MS = 700;
/** Longest package-manager output echoed back in one error row. */
export const MAX_DETAIL = 900;
/** Upper bound for one registry lookup, so a hung source cannot stall a cycle. */
export const LOOKUP_TIMEOUT_MS = 15_000;
/** How long a request waits before answering with the cycle still running. */
export const ROUTE_WAIT_MS = 12_000;
/** Identifies the loaded host generation; the panel shows it in the footer. */
export const BUILD = 49;
/** The published package version, read once so the panel can show it. */
export const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();
