    /** Subscribe a component to the store. */
    function useStore() {      const [, setTick] = React.useState(0);
      React.useEffect(() => {
        const listener = () => setTick((value) => value + 1);
        store.listeners.add(listener);
        return () => {
          store.listeners.delete(listener);
        };
      }, []);
      return store;
    }

    /** Relative timestamp for the header, with the exact time in the tooltip. */
    const formatWhen = (value) => {
      if (!value) return translate('panel.never');
      const diff = Date.now() - value;
      if (diff < 60_000) return translate('panel.justNow');
      const minutes = Math.round(diff / 60_000);
      if (minutes < 60) return translate('panel.minutesAgo', { n: minutes });
      const hours = Math.round(minutes / 60);
      if (hours < 24) return translate('panel.hoursAgo', { n: hours });
      try {
        return new Date(value).toLocaleString(activeLocale === 'zh' ? 'zh-CN' : 'en-US');
      } catch {
        return String(value);
      }
    };

    /** Clock-only timestamp for source rows. */
    const formatClock = (value) => {
      if (!value) return '—';
      try {
        return new Date(value).toLocaleTimeString(activeLocale === 'zh' ? 'zh-CN' : 'en-US', {
          hour: '2-digit',
          minute: '2-digit',
        });
      } catch {
        return String(value);
      }
    };

    /** Where a plugin came from, used for ordering and labels in the picker. */
    const specKind = (spec) => {
      const value = text(spec);
      if (/^(file|link):/i.test(value)) return 'local';
      if (/^(git\+|git:|https?:\/\/[^\s]*\.git|git@)/i.test(value)) return 'git';
      return 'registry';
    };

    /**
     * Ranking inside the picker. A plugin with no remote source comes first
     * because it needs a human decision; then plugins whose current install came
     * from a local path but which do have a source, then git, then registry.
     */
    const sortPickerItems = (items) =>
      [...items].sort((left, right) => {
        const rank = (item) => {
          if (!item.portable) return 0;
          const kind = item.kind || specKind(item.spec);
          if (kind === 'local') return 1;
          if (kind === 'git') return 2;
          return 3;
        };
        const delta = rank(left) - rank(right);
        if (delta !== 0) return delta;
        if (Boolean(left.installed) !== Boolean(right.installed)) return left.installed ? -1 : 1;
        return text(left.name).localeCompare(text(right.name));
      });

    /** Shorten a long install spec for a single row while keeping it in the title. */
    const shorten = (value, limit = 34) => {
      const input = text(value);
      return input.length <= limit ? input : `${input.slice(0, limit - 1)}…`;
    };

    /** One line describing a picker row's state, including where it came from. */
    const pickerState = (item) => {
      const kind = item.kind || specKind(item.spec);
      const origin =
        kind === 'local'
          ? translate('pick.localSource')
          : kind === 'git'
            ? translate('pick.gitSource')
            : '';
      if (!item.compatible) {
        return { label: translate('account.item.incompatible'), tone: 'bad' };
      }
      if (!item.installed && !item.portable) {
        return { label: translate('pick.noRemote'), tone: 'bad' };
      }
      if (item.installed) {
        return {
          label: origin
            ? `${translate('account.item.installed')} · ${origin}`
            : translate('account.item.installed'),
          tone: origin ? 'warn' : 'ok',
        };
      }
      return {
        label: origin
          ? `${translate('account.item.missing')} · ${origin}`
          : translate('account.item.missing'),
        tone: origin ? 'warn' : '',
      };
    };

    /** The Host's portable/installSpec pair is authoritative for picker rows. */
    const previewSelectable = (item) =>
      Boolean(item)
      && item.compatible !== false
      && !item.installed
      && item.portable === true
      && typeof item.installSpec === 'string'
      && item.installSpec.trim().length > 0;

    const previewSelection = (items) =>
      (Array.isArray(items) ? items : []).filter(previewSelectable).map((item) => text(item.name));

    /** Only http(s) links may become hrefs; plugin metadata is not trusted. */
    const safeHttpUrl = (value) => {
      const raw = text(value).trim();
      if (!raw) return '';
      try {
        const base = typeof window !== 'undefined' && window.location && window.location.href
          ? window.location.href
          : 'http://localhost/';
        const parsed = new URL(raw, base);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : '';
      } catch {
        return '';
      }
    };

    /** A success is only a success when the Host explicitly said ok: true. */
    const actionSucceeded = (outcome) =>
      Boolean(outcome) && typeof outcome === 'object' && outcome.ok === true && !text(outcome.error);

    /** A user-facing reason for any rejected, missing or unsupported outcome. */
    const actionOutcomeMessage = (outcome) => {
      if (!outcome || typeof outcome !== 'object') {
        return '操作没有返回可核实的结果，本次未确认成功；请刷新后检查插件状态。';
      }
      const reason = text(outcome.error) || text(outcome.text);
      if (reason) return reason;
      if (outcome.status === 'unsupported') return '当前 DSH 不支持这项操作。';
      if (outcome.status === 'cancelled') return '操作被取消，未完成。';
      if (outcome.status === 'overridden') return '操作结果被其它操作覆盖，未确认应用。';
      return `操作未确认成功${outcome.status ? `（${text(outcome.status)}）` : ''}。`;
    };

    const SETTLED_RUNTIME_PHASES = new Set(['active', 'loaded', 'ready', 'running', 'mounted', 'succeeded', 'ok']);

    /**
     * Runtime rows whose fiber has not reached a settled phase yet. These must
     * not be presented as healthy extensions.
     */
    const runtimePendingCount = (row) => {
      const entries = Array.isArray(row?.runtime?.rows) ? row.runtime.rows : [];
      if (row?.enabled === false) return 0;
      return entries.filter((entry) => entry
        && entry.enabled !== false
        && !entry.diagnostic
        && text(entry.phase) !== 'failed'
        && !SETTLED_RUNTIME_PHASES.has(text(entry.phase))).length;
    };

    /**
     * Runtime rows that are deliberately disabled rather than waiting to load.
     * DSH omits live entry ids for an unselected bundle, so treating the
     * resulting empty phase as "loading" would leave it spinning forever.
     */
    const runtimeDisabledCount = (row) => {
      const entries = Array.isArray(row?.runtime?.rows) ? row.runtime.rows : [];
      if (row?.enabled === false) return entries.length;
      return entries.filter((entry) => entry && entry.enabled === false).length;
    };

    const shownStatus = (row) => {
      const status = text(row?.status) || 'current';
      const note = text(row?.note);
      // A preserved-but-unconfirmed update and an incomplete install are both
      // package-level outcomes; show them instead of collapsing into a generic
      // extension failure so the row offers the right repair path.
      if (note === 'update-failed-preserved') return 'unconfirmed';
      if (note === 'install-incomplete') return 'incomplete';
      if ((row?.runtime?.failed ?? 0) > 0) return 'failed';
      if (UNVERIFIED_NOTES.has(row?.note)) return 'unknown';
      // Background updates can be off temporarily (auto-update-off) or for
      // one cycle (deferred). A known newer version is still actionable by
      // hand, so it must not inherit the dim "skipped" state.
      const newer = text(row?.to) && text(row?.to) !== text(row?.from);
      // Releasing a held version restores its updater prompt. Be defensive
      // with reports produced by older Hosts that marked it "current".
      if (status === 'current' && newer) return 'available';
      if (status === 'skipped' && newer && ['auto-update-off', 'deferred'].includes(text(row?.note))) return 'available';
      return status;
    };

    /**
     * Ranking inside one category: whatever the user has to act on comes first,
     * in the same order the panel offers the fix — a failed extension, then an
     * available upgrade, then any dependency gap (required or optional), then the
     * alias that can only be upgraded by hand. Quiet rows sink to the bottom.
     */
    const statusRank = (row) => {
      if ((row?.runtime?.failed ?? 0) > 0) return 0;
      const shown = shownStatus(row);
      if (shown === 'unconfirmed' || shown === 'incomplete') return 0;
      const upgrade = text(row?.to) && text(row?.to) !== text(row?.from);
      if (upgrade) return 1;
      const gaps =
        (Array.isArray(row?.deps?.missing) ? row.deps.missing.length : 0) +
        (Array.isArray(row?.deps?.optionalMissing) ? row.deps.optionalMissing.length : 0);
      if (gaps > 0) return 2;
      if (text(row?.note) === 'alias-manual') return 3;
      const status = shown;
      if (status === 'failed') return 0;
      if (status === 'unknown') return 4;
      if (status === 'updated') return 5;
      if (status === 'skipped') return 6;
      return 7;
    };
