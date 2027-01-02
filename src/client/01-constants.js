    const NS = 'dsh-updater';
    const STATUS_URL = 'api/dsh-updater/status';
    const CHECK_URL = 'api/dsh-updater/check';
    const RETRY_SOURCES_URL = 'api/dsh-updater/retry-sources';
    const SETTINGS_URL = 'api/dsh-updater/settings';
    const ACTION_URL = 'api/dsh-updater/action';
    const IMPORT_URL = 'api/dsh-updater/import';
    const SOURCES_URL = 'api/dsh-updater/sources';
    const OPEN_URL = 'api/dsh-updater/open';
    const UPGRADE_ALL_URL = 'api/dsh-updater/upgrade-all';
    const UPGRADE_ALL_CANCEL_URL = 'api/dsh-updater/upgrade-all/cancel';
    const ACCOUNT_URL = 'api/dsh-updater/account';
    const ACCOUNT_SAVE_URL = 'api/dsh-updater/account/save';
    const ACCOUNT_PREVIEW_URL = 'api/dsh-updater/account/preview';
    const ACCOUNT_APPLY_URL = 'api/dsh-updater/account/apply';
    const ACK_URL = 'api/dsh-updater/ack';
    const RESTART_URL = 'api/dsh-updater/restart';
    /** Rows per page offered in the plugin card head. */
    const PAGE_SIZES = [10, 20, 30];
    const DEFAULT_PAGE_SIZE = 20;
    /** With scheduled checks off, a report older than this is re-checked on open. */
    const STALE_REPORT_MINUTES = 5;
    /** Sort choices for the plugin list; `default` keeps the actionable rows first. */
    const SORT_MODES = ['default', 'name', 'install-new', 'install-old'];

    /** Quote one value for the local shell; never interpolate raw input. */
    const shellQuote = (value) => {
      const raw = text(value);
      const windows = typeof navigator !== 'undefined'
        && /windows|win32|win64|wow64/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);
      return `'${raw.replace(/'/g, windows ? "''" : `'\\''`)}'`;
    };

    /** Comparator for one sort mode; missing install times sink to the bottom. */
    const compareRows = (mode) => (left, right) => {
      if (mode === 'name') return text(left.name).localeCompare(text(right.name));
      if (mode === 'install-new' || mode === 'install-old') {
        const a = Number(left.installedAt) || 0;
        const b = Number(right.installedAt) || 0;
        if (a !== b) return mode === 'install-new' ? b - a : a - b;
        return text(left.name).localeCompare(text(right.name));
      }
      const byRank = statusRank(left) - statusRank(right);
      if (byRank !== 0) return byRank;
      return text(left.name).localeCompare(text(right.name));
    };
    /** Bumped on every client change; the panel shows the package version instead. */

    /** Whether this page is running on a phone or tablet. */
    const DEVICE = (() => {
      try {
        const ua = navigator.userAgent || '';
        if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MiuiBrowser|MicroMessenger/i.test(ua)) {
          return 'mobile';
        }
        return navigator.maxTouchPoints > 1 && window.innerWidth < 900 ? 'mobile' : 'desktop';
      } catch {
        return 'desktop';
      }
    })();
    /** Idle read of the cached Host report; never starts a network check. */
    const POLL_MS = 30_000;
    /** Notes that mean "the source could not be asked", not "already newest". */
    const UNVERIFIED_NOTES = new Set(['not-updatable', 'not-found', 'no-compatible-version', 'github-rate-limited', 'api-unavailable']);
    const INTERVAL_CHOICES = [15, 30, 60, 120, 240, 480, 720];
