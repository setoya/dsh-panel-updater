    /**
     * Decide whether opening the panel should start a full Host check.
     * With scheduled checks enabled the Host timer already owns freshness, so
     * opening or reopening the panel must stay read-only. With scheduling off,
     * the panel remains the documented checked-on-open path after 5 minutes.
     */
    function shouldCheckOnOpen(report, now = Date.now()) {
      // A failed or discarded GET returns null; it must never be mistaken for
      // an outdated report and turned into a POST /check.
      if (!report || typeof report !== 'object') return false;
      if (report.running) return false;
      const settings = report.settings || {};
      const schedule = report.runtime && report.runtime.schedule;
      if (settings.autoCheck !== false && schedule && schedule.autoCheck) {
        const nextCheckAt = Number(schedule.nextCheckAt) || 0;
        return nextCheckAt > 0 && now >= nextCheckAt;
      }
      const finished = Number(report.finishedAt) || 0;
      if (!finished) return true;
      return (now - finished) / 60000 > STALE_REPORT_MINUTES;
    }

    /** True for "restart to apply" messages, never for "no restart needed". */
    function needsRestartNotice(message) {
      const raw = text(message);
      if (!/重启/i.test(raw)) return false;
      return !/(?:无需|无须|不用|不需要|不必|不会|不影响|无需先).{0,12}重启/i.test(raw);
    }

    function UpdaterPage() {
      const state = useStore();
      const started = React.useRef(false);
      const toastTimer = React.useRef(null);
      const killTimer = React.useRef(null);
      const rollbackRequest = React.useRef(0);
      const timers = React.useRef(new Set());
      const mounted = React.useRef(true);
      const [openRows, setOpenRows] = React.useState(() => new Set());
      const [confirmKill, setConfirmKill] = React.useState(null);
      const [confirmDiscard, setConfirmDiscard] = React.useState(null);
      const discardTimer = React.useRef(null);
      const [rollbackPanel, setRollbackPanel] = React.useState(null);
      const [copiedTag, setCopiedTag] = React.useState('');
      const [notice, setNotice] = React.useState(null);
      const [sheet, setSheet] = React.useState(null);
      const [syncTab, setSyncTab] = React.useState('code');
      const [sourceDraft, setSourceDraft] = React.useState('');
      const [sourceCopied, setSourceCopied] = React.useState('');
      const [confirmSource, setConfirmSource] = React.useState('');
      const [autoReloading, setAutoReloading] = React.useState(false);
      const [bulkResult, setBulkResult] = React.useState(null);

      /** Track every panel-owned timer so unmount cannot leave work behind. */
      const schedule = (callback, milliseconds) => {
        const id = setTimeout(() => {
          timers.current.delete(id);
          if (mounted.current) callback();
        }, milliseconds);
        timers.current.add(id);
        return id;
      };

      const flash = (message, tone = 'ok') => {
        if (toastTimer.current) clearTimeout(toastTimer.current);
        const restart = needsRestartNotice(message) && Boolean(store.report?.runtime?.restart);
        setNotice({ text: message, tone, restart });
        if (!restart) toastTimer.current = schedule(() => setNotice(null), 4200);
      };
      const toastOutcome = (outcome, successMessage) => {
        const ok = actionSucceeded(outcome);
        flash(ok ? successMessage : actionOutcomeMessage(outcome), ok ? 'ok' : 'bad');
        return ok;
      };
      const toastAccountOutcome = (outcome) => {
        if (!outcome) return false;
        const ok = outcome.ok === true;
        flash(outcome.text || actionOutcomeMessage(outcome), ok ? (outcome.warning ? 'info' : 'ok') : 'bad');
        return ok;
      };
      const retrySources = async () => {
        const outcome = await runSourceRetry();
        if (actionSucceeded(outcome)) {
          flash('已请求重新读取插件源，稍后自动刷新结果。', 'info');
          schedule(() => void readStatus(), 1600);
        } else {
          flash(actionOutcomeMessage(outcome), 'bad');
        }
        return outcome;
      };
      const upgradeAllWithFeedback = async () => {
        const outcome = await runUpgradeAll();
        if (outcome && outcome.pending) {
          flash(outcome.text || '批量升级仍在后台进行，完成后会自动刷新页面。', 'info');
          return outcome;
        }
        return toastOutcome(outcome, '批量升级完成。');
      };
      const cancelUpgradeAllWithFeedback = async () => {
        const outcome = await cancelUpgradeAll();
        if (actionSucceeded(outcome)) {
          flash(outcome.text || '已请求停止后续批量升级；当前插件完成或恢复后停止。', 'info');
          return outcome;
        }
        flash(actionOutcomeMessage(outcome), 'bad');
        return outcome;
      };
      const copyText = async (value, tag, success) => {
        try {
          if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('剪贴板不可用');
          await navigator.clipboard.writeText(value);
          setCopiedTag(tag);
          schedule(() => setCopiedTag((current) => (current === tag ? '' : current)), 2600);
          if (success) flash(success);
          return true;
        } catch (error) {
          flash(`复制失败：${describe(error)}`, 'bad');
          return false;
        }
      };

      const probeScheme = () => {
        const page = document.querySelector('.dshu-page');
        if (!page) return;
        const probe = document.createElement('span');
        probe.style.cssText = 'position:absolute;left:-9999px;top:0;color:var(--dshu-fg)';
        page.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        const parts = resolved.match(/[\d.]+/g);
        if (!parts) return;
        const [r, g, b] = parts.slice(0, 3).map(Number);
        const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        // The probe reads the label (foreground) color: light text belongs to
        // a dark surface, dark text to a light surface.
        const scheme = luminance > 0.5 ? 'dark' : 'light';
        if (page.dataset.scheme !== scheme) page.dataset.scheme = scheme;
      };

      React.useEffect(() => {
        mounted.current = true;
        return () => {
          mounted.current = false;
          if (toastTimer.current) clearTimeout(toastTimer.current);
          toastTimer.current = null;
          for (const timer of timers.current) clearTimeout(timer);
          timers.current.clear();
          if (killTimer.current) clearTimeout(killTimer.current);
          killTimer.current = null;
          if (discardTimer.current) clearTimeout(discardTimer.current);
          discardTimer.current = null;
        };
      }, []);

      React.useEffect(() => {
        if (started.current) return;
        started.current = true;
        commit({
          syncCode: null, codeCopied: false, showImport: false, codeInput: '', page: 1,
          selected: [], pickMode: false, previewSelected: [], preview: null, applyImportedSettings: true,
        });
        void readStatus().then((report) => {
          if (!mounted.current || !report) return;
          if (!shouldCheckOnOpen(report)) return;
          if (store.actionBusy || store.loading || store.upgradeBusy || store.settingsSaving) return;
          if (store.settingsDirty || store.accountBusy || store.syncBusy) return;
          void runCheck();
        });
        void refreshAccount();
      }, []);

      React.useEffect(() => {
        if (typeof requestAnimationFrame !== 'function') return undefined;
        const frame = requestAnimationFrame(probeScheme);
        return () => {
          if (frame !== null && frame !== undefined && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(frame);
          }
        };
      }, [state.localeRevision]);

      /**
       * Reload after any real install, whether it came from a row button, the
       * upgrade-all batch, or a silent background check. The Host's monotonic
       * install sequence is observed in `commit`, so no transient toast or
       * per-click action has to be tracked here. A package transaction must be
       * completely over before the page is refreshed.
       */
      const refreshPending = Boolean(state.refreshPending);
      const liveForRefresh = state.report;
      const settingsBeingEdited = Boolean(sheet) || Boolean(state.settingsSaving)
        || Boolean(state.settingsDirty) || Boolean(text(state.codeInput).trim());
      const refreshBusy = Boolean(state.actionBusy) || Boolean(state.loading) || Boolean(state.upgradeBusy)
        || Boolean(liveForRefresh && (liveForRefresh.running
          || (liveForRefresh.upgradeAll && liveForRefresh.upgradeAll.running)
          || (liveForRefresh.sync && liveForRefresh.sync.running)
          || (liveForRefresh.accountSync && liveForRefresh.accountSync.running)))
        || Boolean(state.accountBusy) || Boolean(state.syncBusy) || settingsBeingEdited;
      React.useEffect(() => {
        if (!refreshPending || refreshBusy) {
          if (autoReloading) setAutoReloading(false);
          return undefined;
        }
        setAutoReloading(true);
        const timer = setTimeout(() => {
          try {
            window.location.reload();
          } catch (error) {
            setAutoReloading(false);
            commit({ refreshPending: false });
            flash('页面自动刷新失败，请手动刷新（Ctrl+R / ⌘R）。', 'bad');
          }
        }, 1200);
        return () => clearTimeout(timer);
      }, [refreshPending, refreshBusy, settingsBeingEdited]);

      const live = state.report;
      // A valid empty report is authoritative. Falling back to an older
      // settled report here would resurrect deleted plugins in the UI.
      const display = live || state.settled;
      const running = Boolean(state.loading) || Boolean(live && live.running);
      const retryingSources = Boolean(state.retryingSources) || Boolean(live && live.retryingSources);
      const settings = state.settings || {};
      const rows = ((display && display.plugins) || []).filter((row) => row && row.name);
      const profileDir = text(display && display.runtime && display.runtime.profileDir);
      const selfVersion = rows.find((row) => text(row.name) === 'dsh-panel-updater');
      const updaterVersion = text(display && display.runtime && display.runtime.version)
        || text(selfVersion && selfVersion.from);
      const installedUpdaterVersion = text(selfVersion && selfVersion.from);
      const updaterVersionMismatch = Boolean(
        updaterVersion && installedUpdaterVersion
        && updaterVersion.replace(/^v/i, '') !== installedUpdaterVersion.replace(/^v/i, ''),
      );
      const upgradeAll = (live && live.upgradeAll) || null;
      const upgradeRunning = Boolean(state.upgradeBusy) || Boolean(upgradeAll && upgradeAll.running);
      const upgradeItems = Array.isArray(upgradeAll && upgradeAll.items) ? upgradeAll.items : [];
      const upgradeDone = Number(upgradeAll && upgradeAll.processed !== undefined ? upgradeAll.processed : upgradeItems.length) || 0;
      const upgradeTotal = Number(upgradeAll && upgradeAll.total) || 0;
      const upgradeCurrent = text(upgradeAll && upgradeAll.current);
      const upgradeCancelRequested = Boolean(upgradeAll && upgradeAll.cancelRequested);
      // Reports from older updater builds have no capability table. Only an
      // explicit `false` from a newer Host hides an action; missing stays optimistic.
      const managerApi = display && display.runtime && display.runtime.capabilities
        && display.runtime.capabilities.pluginManager
        ? display.runtime.capabilities.pluginManager.methods || {}
        : null;
      const supportsApi = (method) => !managerApi || managerApi[method] !== false;
      const accountBusy = Boolean(state.accountBusy) || applyRunning(live);
      const syncBusy = Boolean(state.syncBusy) || Boolean(live && live.sync && live.sync.running)
        || Boolean(live && live.accountSync && live.accountSync.running);
      const anyBusy = Boolean(state.actionBusy) || running || retryingSources
        || upgradeRunning || accountBusy || syncBusy || Boolean(state.restartBusy);
      const restartSupported = Boolean(display && display.runtime && display.runtime.restart === true);
      const restarting = Boolean(state.restartBusy) || Boolean(display && display.runtime && display.runtime.restarting);
      const requestRestart = async () => {
        if (restarting) return { ok: false, busy: true, status: 'busy', error: '正在重启 DSH，请稍候。' };
        const outcome = await runRestart();
        if (outcome && outcome.ok) {
          flash('已发出重启请求，DSH 即将重新启动…', 'info');
        } else {
          flash(actionOutcomeMessage(outcome), 'bad');
        }
        return outcome;
      };
      const restartButton = (key, extraClass = '') => {
        if (!restartSupported) return null;
        return h('button', {
          key: `restart:${key}`,
          type: 'button',
          className: `dsu-act accent dsu-restart-btn ${extraClass}`.trim(),
          disabled: anyBusy,
          'aria-busy': restarting || undefined,
          'aria-label': '重启 DSH',
          title: restarting ? '正在重启 DSH' : '立即重启 DSH 以加载刚安装的版本或启停状态',
          onClick: (event) => {
            if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
            void requestRestart();
          },
        }, restarting ? '正在重启…' : '重启 DSH');
      };
      const statusText = (status) => {
        return translateOr(`status.${status}`, ({
          repaired: '已修复', updated: '已更新', available: '可更新', skipped: '跳过',
          unknown: '未核对', failed: '失败', current: '最新', blocked: '需升级 DSH',
          unconfirmed: '未确认', incomplete: '安装不完整',
        }[status] || status));
      };
      const noteText = (note) => {
        if (!note) return '';
        return translateOr(`note.${note}`, note);
      };
      const repairSuccess = (name) => {
        const action = state.lastAction;
        if (!action || action.action !== 'repair' || action.name !== name || action.ok !== true) return false;
        if (action.status === 'remounted') return true;
        if (action.status !== 'repaired') return false;
        return !(Array.isArray(action.rows) && action.rows.some((item) => item && item.error));
      };
      const viewAll = rows.map((row, index) => {
        const name = text(row.name);
        const category = text(row.category) || 'registry';
        // A registry-installed updater describes its real origin just like any
        // other npm package. A linked/dev or Git checkout stays in the local
        // group; its API category is still "self" for the safety guards below.
        const merged = category === 'self'
          ? (row.selfUpdateable === true ? 'registry' : 'local')
          : category === 'git' ? 'local' : category;
        const rawStatus = shownStatus(row);
        const repaired = repairSuccess(name);
        const blocked = text(row.note) === 'incompatible-host';
        const failed = Number(row.runtime && row.runtime.failed) || 0;
        const total = Number(row.runtime && row.runtime.total) || 0;
        const pendingRuntime = runtimePendingCount(row);
        const disabledRuntime = runtimeDisabledCount(row);
        const normalized = Math.max(0, total - failed - pendingRuntime - disabledRuntime);
        const from = text(row.from);
        const to = text(row.to);
        const hasNewer = Boolean(to) && to !== from && to !== '—';
        const rawNote = text(row.note);
        const note = repaired ? '扩展已重新挂载' : rawNote;
        const versionIgnored = rawNote === 'version-ignored';
        const unconfirmed = rawNote === 'update-failed-preserved';
        const incomplete = rawNote === 'install-incomplete';
        const failedRow = rawStatus === 'failed' || failed > 0;
        const unverified = !repaired && !blocked && !failedRow
          && (['skipped', 'unknown'].includes(rawStatus) || UNVERIFIED_NOTES.has(rawNote));
        const checkKey = `${name}@${from || 'unknown'}`;
        const ignoredChecks = Array.isArray(settings.ignoredChecks) ? settings.ignoredChecks : [];
        const checkIgnored = unverified && ignoredChecks.includes(checkKey);
        const status = repaired ? 'repaired' : blocked ? 'blocked' : checkIgnored ? 'ignored' : rawStatus;
        const canUpgrade =
          hasNewer &&
          supportsApi('updateBundle') &&
          !['failed', 'skipped', 'updated', 'repaired', 'unconfirmed', 'incomplete'].includes(rawStatus) &&
          !repaired;
        const isSelf = name === 'dsh-panel-updater' || category === 'self';
        const selfUpdateable = isSelf && row.selfUpdateable === true;
        const links = row.links || {};
        const deps = row.deps || {};
        const missing = Array.isArray(deps.missing) ? deps.missing : [];
        const optionalMissing = Array.isArray(deps.optionalMissing) ? deps.optionalMissing : [];
        const installable = Array.isArray(deps.installable) ? deps.installable : [];
        const origin = merged === 'local' ? '本地' : merged === 'git' ? 'git' : 'npm';
        const blockedDetail = blocked
          ? `需要 DSH ${text(row.requiresHost) || '更高版本'}，当前 ${text(row.hostVersion) || '版本较旧'}`
          : '';
        const displayNote = blockedDetail || (checkIgnored ? noteText('unverified-ignored') : noteText(note));
        const needsAgent = canUpgrade || missing.length > 0 || optionalMissing.length > 0
          || failed > 0 || pendingRuntime > 0 || rawStatus === 'failed' || unconfirmed || incomplete || blocked || rawNote === 'alias-manual';
        const filter = (rawStatus === 'failed' || failed > 0 || unconfirmed || incomplete) && !repaired
          ? 'problem'
          : blocked
            ? 'blocked'
            : versionIgnored
            ? 'ignored'
            : checkIgnored
            ? 'ignored'
            : unverified
            ? 'unknown'
            : canUpgrade
              ? 'upgrade'
              : 'current';
        return { row, index, name, category: merged, rawStatus, status, repaired, failed, total, pendingRuntime, disabledRuntime, normalized, from, to, hasNewer, note, displayNote, canUpgrade, isSelf, selfUpdateable, links, deps, missing, optionalMissing, installable, origin, blocked, needsAgent, filter, unverified, checkIgnored, checkKey, unconfirmed, incomplete };
      });
      const counts = { all: viewAll.length, upgrade: 0, problem: 0, blocked: 0, unknown: 0, ignored: 0, current: 0 };
      for (const item of viewAll) counts[item.filter] += 1;
      const CHIPS = [
        ['all', '全部', ''],
        ...(counts.upgrade > 0 ? [['upgrade', '可更新', 'accent']] : []),
        ...(counts.problem > 0 ? [['problem', '有问题', 'bad']] : []),
        ...(counts.blocked > 0 ? [['blocked', '需升级 DSH', 'dim']] : []),
        ...(counts.unknown > 0 ? [['unknown', '未核对', 'dim']] : []),
        ...(counts.ignored > 0 ? [['ignored', '已忽略', 'dim']] : []),
        ['current', '已是最新', 'good'],
      ];
      const requestedFilter = CHIPS.some(([key]) => key === state.filter) ? state.filter : 'all';
      const filter = requestedFilter === 'all' ? 'all' : requestedFilter;
      React.useEffect(() => {
        if (state.filter && state.filter !== filter) commit({ filter, page: 1 });
      }, [state.filter, filter]);
      const filtered = viewAll.filter((item) => filter === 'all' || item.filter === filter);
      // The default view is not report order: failed, upgradable and
      // unverified rows come first so the list opens on what needs attention.
      const sorted = [...filtered].sort(compareRows(state.sortMode || 'default'));
      const pageSize = Number(state.pageSize) || 20;
      const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
      const page = Math.min(Math.max(1, Number(state.page) || 1), totalPages);
      const pageRows = sorted.slice((page - 1) * pageSize, page * pageSize);
      const GROUPS = [
        { key: 'registry', title: '云端安装', note: '来自 npm 源' },
        { key: 'local', title: '本地链接', note: '指向本机目录、项目与 Git 来源' },
      ];
      const grouped = GROUPS.map((group) => ({ ...group, items: pageRows.filter((item) => item.category === group.key) })).filter((group) => group.items.length > 0);
      const selectedRaw = Array.isArray(state.selected) ? state.selected : [];
      const selectableNames = viewAll.filter((item) => !item.isSelf).map((item) => item.name);
      // Selections survive filter/page changes, but names which no longer
      // exist (or became protected while selected) are never counted.
      const selectedNames = selectedRaw.filter((name) => selectableNames.includes(name));
      const previewSelectedNames = Array.isArray(state.previewSelected) ? state.previewSelected : [];
      const pickMode = Boolean(state.pickMode);
      const selectableRows = pageRows.filter((item) => !item.isSelf);
      const allVisibleSelected = selectableRows.length > 0 && selectableRows.every((item) => selectedNames.includes(item.name));
      const visibleSelectedCount = selectableRows.filter((item) => selectedNames.includes(item.name)).length;
      const hiddenSelectedCount = Math.max(0, selectedNames.length - visibleSelectedCount);
      React.useEffect(() => {
        if (selectedRaw.length !== selectedNames.length) commit({ selected: selectedNames });
      }, [selectedRaw.join('\u0000'), selectedNames.join('\u0000')]);
      const toggleOpen = (name) => {
        setRollbackPanel((current) => (current && current.name === name ? null : current));
        setOpenRows((previous) => {
          const next = new Set(previous);
          if (next.has(name)) next.delete(name);
          else next.add(name);
          return next;
        });
      };
      const closeRollback = (name) => setRollbackPanel((current) => (current && current.name === name ? null : current));
      const loadRollbackOptions = async (name) => {
        if (store.actionBusy || store.upgradeBusy) return;
        const request = ++rollbackRequest.current;
        setRollbackPanel({
          name,
          loading: true,
          error: '',
          versions: [],
          total: 0,
          installedVersion: '',
          kind: '',
          query: '',
          selected: '',
        });
        const outcome = await runAction(name, 'rollback-options');
        setRollbackPanel((current) => {
          if (!current || current.name !== name || request !== rollbackRequest.current) return current;
          if (!actionSucceeded(outcome)) {
            return { ...current, loading: false, error: actionOutcomeMessage(outcome) };
          }
          const versions = Array.isArray(outcome.versions) ? outcome.versions : [];
          return {
            ...current,
            loading: false,
            error: '',
            versions,
            total: Number(outcome.total) || versions.length,
            installedVersion: text(outcome.current),
            kind: text(outcome.kind),
          };
        });
      };
      const toggleRollbackOptions = (name) => {
        if (rollbackPanel && rollbackPanel.name === name) {
          closeRollback(name);
          return;
        }
        void loadRollbackOptions(name);
      };
      const armKill = (name) => {
        if (killTimer.current) clearTimeout(killTimer.current);
        setConfirmKill(name);
        killTimer.current = schedule(() => setConfirmKill((current) => (current === name ? null : current)), 5000);
      };
      const toggleUninstall = (name) => {
        const item = viewAll.find((candidate) => candidate.name === name);
        if (!item || item.isSelf) return;
        setConfirmKill(null);
        setBulkResult(null);
        const current = new Set(selectedNames);
        if (current.has(name)) current.delete(name);
        else current.add(name);
        commit({ selected: Array.from(current) });
      };
      const uninstallSelected = async () => {
        if (selectedNames.length === 0 || state.actionBusy) return;
        if (confirmKill !== '__batch__') {
          armKill('__batch__');
          return;
        }
        setConfirmKill(null);
        setBulkResult(null);
        const targets = selectedNames
          .map((name) => viewAll.find((candidate) => candidate.name === name))
          .filter((item) => item && !item.isSelf);
        if (targets.length === 0) {
          commit({ pickMode: false, selected: [] });
          const message = '选中的插件已不在当前列表中，请重新选择。';
          setBulkResult({ tone: 'bad', text: message });
          flash(message, 'bad');
          return;
        }
        let done = 0;
        const failed = [];
        for (const item of targets) {
          const outcome = await runAction(item.name, 'uninstall');
          if (actionSucceeded(outcome)) {
            done += 1;
            setOpenRows((previous) => {
              if (!previous.has(item.name)) return previous;
              const next = new Set(previous);
              next.delete(item.name);
              return next;
            });
          } else {
            failed.push({ name: item.name, reason: actionOutcomeMessage(outcome) });
          }
        }
        commit({ selected: failed.map((entry) => entry.name), pickMode: failed.length > 0 });
        const details = failed.slice(0, 2).map((entry) => `${entry.name}：${entry.reason}`).join('；');
        const message = failed.length > 0
          ? `已卸载 ${done} 个，${failed.length} 个失败${details ? `（${details}）` : ''}；失败项已保留选中。`
          : `已卸载 ${done} 个插件。`;
        setBulkResult({ tone: failed.length > 0 ? 'bad' : 'ok', text: message });
        flash(message, failed.length > 0 ? 'bad' : 'ok');
      };
      const openSheet = (next) => {
        setSheet(next);
        if (next === 'sources') void readStatus();
        if (next === 'settings') void refreshAccount();
      };

      const renderSwitch = (on, onClick, disabled) => h(
        'button',
        { type: 'button', role: 'switch', 'aria-checked': Boolean(on), className: `dsu-switch${on ? ' on' : ''}`, onClick, disabled: Boolean(disabled) },
        h('span', { className: 'knob' }),
      );

      const allPreviewPicked = (items) => {
        const possible = previewSelection(items);
        return possible.length > 0 && possible.every((name) => previewSelectedNames.includes(name));
      };

      const renderPicker = () => {
        const preview = state.preview;
        if (!preview) return null;
        if (!Array.isArray(preview.items) || preview.items.length === 0) {
          return h('p', { className: `dsu-msg ${state.accountError ? 'bad' : 'dim'}`, style: { marginTop: '10px' } },
            state.accountError || '没有可显示的插件。');
        }
        if (state.previewDismissed) {
          return h('p', { className: 'dsu-msg dim', style: { marginTop: '10px' } },
            '已收起上次的同步预览。 ',
            h('button', { type: 'button', className: 'dsu-act', onClick: () => commit({ previewDismissed: false }) }, '重新查看'));
        }
        const items = sortPickerItems([...preview.items]);
        const installableCount = previewSelection(items).length;
        const codeHasSettings = preview.source === 'code'
          && Object.keys(portableSettings(state.codeDoc && state.codeDoc.settings).settings).length > 0;
        return h('div', { className: 'dsu-picker' },
          h('div', { className: 'dsu-pk-head' },
            h('b', null, preview.source === 'code' ? '从同步码导入' : '从账号快照选择'),
            h('span', null, `已选 ${previewSelectedNames.length} / ${installableCount} 个可安装`)),
          h('div', { className: 'dsu-pk-list' }, items.map((item) => {
            const name = text(item.name);
            const canPick = previewSelectable(item) && !accountBusy;
            const checked = previewSelectedNames.includes(name);
            const st = pickerState(item);
            return h('label', { key: name, className: `dsu-pk${checked ? ' on' : ''}${!previewSelectable(item) ? ' off' : ''}` },
              h('input', { type: 'checkbox', checked, disabled: !canPick, onChange: () => toggleSelected(name) }),
              h('span', { className: 'dsu-pk-main' },
                h('span', { className: 'dsu-pk-name' }, name, h('small', null, ` v${text(item.version) || '—'}`)),
                h('span', { className: 'dsu-pk-spec' }, shorten(text(item.displaySpec || item.spec) || '无可用安装规格', 52))),
              h('span', { className: `dsu-pk-state ${st.tone || ''}` }, st.label));
          })),
          h('div', { className: 'dsu-msg dim', style: { margin: '8px 0', display: 'flex', gap: '8px', alignItems: 'center' } },
            preview.source === 'code'
              ? (codeHasSettings
                ? h('label', { style: { display: 'flex', gap: '6px', alignItems: 'center', cursor: accountBusy ? 'default' : 'pointer' } },
                    h('input', {
                      type: 'checkbox',
                      checked: state.applyImportedSettings !== false,
                      disabled: accountBusy,
                      onChange: (event) => commit({ applyImportedSettings: event.target.checked }),
                    }),
                    '同时应用同步码中的设置（会覆盖本机对应设置）')
                : '同步码里没有可应用的设置，本次仅安装插件。')
              : '账号快照仅安装插件，不应用账号中的设置；设置请用同步码导入。'),
          h('div', { className: 'dsu-pk-foot' },
            h('button', { type: 'button', className: 'dsu-act', disabled: accountBusy, onClick: () => selectAllPreview(!allPreviewPicked(items)) }, allPreviewPicked(items) ? '取消全选' : '全选可安装'),
            state.accountError ? h('span', { className: 'dsu-msg bad' }, state.accountError) : h('span', { className: 'dsu-msg dim' }, '已安装、不可移植和不兼容的插件会保留原样'),
            h('span', { className: 'dsu-pk-grow' }),
            h('button', { type: 'button', className: 'dsu-act', disabled: accountBusy, onClick: () => commit({ previewDismissed: true, accountError: null }) }, '取消'),
            h('button', { type: 'button', className: 'dsu-btn accent', disabled: accountBusy || previewSelectedNames.length === 0, onClick: async () => {
              const result = await applySelected();
              if (result) {
                if (result.pending) {
                  commit({ accountError: null });
                  flash(result.text, 'info');
                } else {
                  commit(result.ok ? { accountError: null } : { accountError: result.text });
                  flash(result.text, result.ok ? 'ok' : 'bad');
                }
              }
            } }, accountBusy ? '正在安装…' : `安装所选 (${previewSelectedNames.length})`)),
        );
      };

      const renderSettings = () => {
        const saving = Boolean(state.settingsSaving);
        const savedState = saving
          ? 'saving'
          : state.settingsError
            ? 'error'
            : state.settingsDirty ? 'dirty' : 'saved';
        const savedLabel = savedState === 'saving'
          ? '保存中…'
          : savedState === 'error'
            ? '保存失败'
            : savedState === 'dirty' ? '未保存' : '已保存';
        const autoCheck = settings.autoCheck !== false;
        const codeTab = syncTab === 'code';
        const info = state.account || null;
        const acct = (info && info.account) || null;
        const snapshot = info && info.snapshot;
        const accountLine = !acct || !acct.available
          ? translate('account.unavailable')
          : acct.signedIn
            ? translate('account.signedIn', { id: text(acct.userId) || text(acct.deviceId) || '—', device: translate(`account.device.${DEVICE}`) })
            : translate('account.signedOut');
        return h(React.Fragment, null,
          h('div', { className: 'dsu-sheet-head' },
            h('div', null,
              h('h2', { className: 'dsu-sheet-title' }, '同步与自检'),
              h('p', { className: 'dsu-sheet-sub' }, '按你的习惯决定什么时候检查、什么时候安装，以及怎样把插件带到另一台设备。')),
            h('button', { type: 'button', className: 'dsu-x', 'aria-label': '关闭', onClick: () => setSheet(null) }, h(DsuIcon, { name: 'close', size: 15 }))),
          h('div', { className: 'dsu-sec first' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, '后台自检'),
              h('span', {
                className: `dsu-saved${savedState === 'saving' ? ' saving' : ''}${savedState === 'error' || savedState === 'dirty' ? ' bad' : ''}`,
                title: state.settingsError || undefined,
              }, savedState === 'saved'
                ? h(React.Fragment, null, h(DsuIcon, { name: 'check', size: 11 }), savedLabel)
                : savedLabel)),
            h('div', { className: 'dsu-panel' },
              h('div', { className: 'dsu-set' },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '按间隔自动检查'), h('div', { className: 'dsu-set-desc' }, '按固定间隔在后台检查，不需要打开面板。')),
                renderSwitch(autoCheck, () => void updateSettings({ autoCheck: !autoCheck }), saving)),
              h('div', { className: `dsu-interval${autoCheck ? '' : ' off'}` },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '检查间隔'), h('div', { className: 'dsu-set-desc' }, '后台自检的频率。')),
                h('select', { className: 'dsu-select', value: Number(settings.intervalMinutes) || 120, disabled: !autoCheck || saving, 'aria-label': '检查间隔', onChange: (event) => void updateSettings({ intervalMinutes: Number(event.target.value) }) },
                  INTERVAL_CHOICES.map((minutes) => h('option', { key: minutes, value: minutes }, minutes < 60 ? `${minutes} 分钟` : `${minutes / 60} 小时`)))),
              h('div', { className: 'dsu-set' },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '启动时检查一次'), h('div', { className: 'dsu-set-desc' }, 'DSH 启动后在后台核对一轮，不打扰当前页面。')),
                renderSwitch(settings.checkOnStartup !== false, () => void updateSettings({ checkOnStartup: !(settings.checkOnStartup !== false) }), saving)),
              h('div', { className: 'dsu-set' },
                h('div', { className: 'dsu-set-main' }, h('div', { className: 'dsu-set-label' }, '发现新版本自动安装'), h('div', { className: 'dsu-set-desc' }, '自动升级已安装的插件，也会更新 npm 安装的更新器自身并由 DSH 热重载；本地源码版不会被覆盖。')),
                renderSwitch(settings.autoUpdate !== false, () => void updateSettings({ autoUpdate: !(settings.autoUpdate !== false) }), saving))),
            h('p', { className: 'dsu-set-note' }, '关闭「按间隔自动检查」后，只有打开面板或手动点击「立即检查」时才检查。每项更改都会即时保存；之后的检查会按新设定重新排期。')),
          state.settingsError
            ? h('p', { className: 'dsu-msg bad' }, `设置未保存：${state.settingsError}`)
            : null,
          h('div', { className: 'dsu-sec' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, '同步到其他设备'),
              h('div', { className: 'dsu-tabs' },
                h('button', { type: 'button', className: `dsu-tab${codeTab ? ' on' : ''}`, onClick: () => { setSyncTab('code'); commit({ accountError: null }); } }, '同步码'),
                h('button', { type: 'button', className: `dsu-tab${codeTab ? '' : ' on'}`, onClick: () => { setSyncTab('account'); void refreshAccount(); } }, '账号快照'))),
            codeTab
              ? h(React.Fragment, null,
                  h('p', { className: 'dsu-codehint' }, '生成一段同步码，自动复制到剪贴板，粘贴到另一台设备即可导入。不需要账号、网盘或文件。'),
                  h('p', { className: 'dsu-msg dim', style: { marginTop: '6px' } },
                    '只携带 4 项检查/安装偏好与可移植的插件源；不含忽略列表、恢复点、凭据、Cookie 或本机路径。'),
                  h('div', { className: 'dsu-syncbtns' },
                    h('button', { type: 'button', className: 'dsu-btn accent', disabled: state.codeBusy || Boolean(state.syncBusy), onClick: async () => {
                      await generateSyncCode();
                      setCopiedTag('');
                    } }, state.codeBusy ? '生成中…' : state.syncCode ? '重新生成并复制' : '生成同步码'),
                    h('button', { type: 'button', className: 'dsu-btn soft', disabled: state.codeBusy, onClick: () => commit({ showImport: !state.showImport, accountError: null }) }, state.showImport ? '收起导入' : '导入同步码')),
                  state.syncCode
                    ? h('div', { className: 'dsu-codebox' },
                        h('div', { className: 'dsu-codehead' },
                          h('span', { className: 'dsu-codeok' }, h(DsuIcon, { name: state.codeCopied ? 'check' : 'copy', size: 12 }), state.codeCopied ? '已自动复制到剪贴板' : '同步码已生成，尚未复制'),
                          h('span', { className: 'dsu-codemet' }, `DSHU1 · ${state.syncCode.length} 字符`)),
                        h('div', { className: 'dsu-codemask', 'aria-hidden': 'true' }, 'DSHU1-', '•'.repeat(20), '••••'),
                        h('div', { className: 'dsu-codestr' },
                          h('button', { type: 'button', className: 'dsu-act', onClick: async () => {
                            const ok = await copySyncCode();
                            if (ok) {
                              setCopiedTag('sync-recopy');
                              schedule(() => setCopiedTag((current) => (current === 'sync-recopy' ? '' : current)), 2600);
                            }
                          } }, copiedTag === 'sync-recopy' ? '已再次复制' : state.codeCopied ? '再次复制' : '复制同步码'),
                          h('span', { className: 'dsu-msg dim' }, '完整内容只在剪贴板里，不在界面上铺开。')))
                    : null,
                  state.showImport
                    ? h('div', { className: 'dsu-import' },
                        h('textarea', { rows: 3, value: state.codeInput || '', placeholder: '在这一台设备粘贴同步码（DSHU1-…）', 'aria-label': '同步码', onChange: (event) => commit({ codeInput: event.target.value }) }),
                        h('div', { className: 'dsu-import-foot' },
                          h('span', { className: `dsu-msg ${state.accountError ? 'bad' : 'dim'}` }, state.accountError || '先解析并预览，确认只会安装缺少的插件。'),
                          h('span', null,
                            h('button', { type: 'button', className: 'dsu-btn soft', onClick: () => commit({ showImport: false, accountError: null }) }, '取消'),
                            ' ',
                            h('button', { type: 'button', className: 'dsu-btn accent', disabled: state.codeBusy || !text(state.codeInput).trim(), onClick: async () => { await importSyncCode(); } }, state.codeBusy ? '解析中…' : '解析并预览'))))
                    : state.accountError && !state.showImport ? h('p', { className: 'dsu-msg bad', style: { marginTop: '9px' } }, state.accountError) : null,
                  state.preview && state.preview.source === 'code' ? renderPicker() : null)
              : h(React.Fragment, null,
                  h('div', { className: 'dsu-account' },
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '账号'), h('dd', { className: acct && acct.available ? 'ok' : 'dim' }, accountLine)),
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '快照'), h('dd', null, snapshot && snapshot.exists ? translate('account.snapshot', { time: formatClock(snapshot.savedAt), n: snapshot.count }) : translate('account.noSnapshot'))),
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '存放位置'), h('dd', null, info && info.root ? text(info.root) : '—')),
                    h('dl', { className: 'dsu-acc-row' }, h('dt', null, '同步盘'), h('dd', { className: info && info.syncedFolder ? 'ok' : 'warn' }, info && info.syncedFolder ? translate('account.syncedBy', { name: text(info.syncedFolder) }) : translate('account.notSynced'))),
                    h('div', { className: 'dsu-msg dim' }, translate('account.noCloud'))),
                  state.savedInfo && !state.accountError ? h('p', { className: 'dsu-msg ok', style: { marginTop: '8px' } }, translate('account.saved', { n: state.savedInfo.count })) : null,
                  state.accountError && !state.preview ? h('p', { className: 'dsu-msg bad', style: { marginTop: '8px' } }, state.accountError) : null,
                  h('div', { className: 'dsu-acc-actions' },
                    h('button', { type: 'button', className: 'dsu-btn accent', disabled: accountBusy, onClick: async () => {
                      const outcome = await saveAccount();
                      if (!outcome || outcome.ok !== true || outcome.warning) toastAccountOutcome(outcome);
                    } }, accountBusy ? '正在处理…' : translate('account.save')),
                    h('button', { type: 'button', className: 'dsu-btn soft', disabled: accountBusy, onClick: async () => {
                      const outcome = await openAccountPreview();
                      if (!outcome || outcome.ok !== true || outcome.warning) toastAccountOutcome(outcome);
                    } }, translate('account.pull'))),
                  renderPicker())));
      };

      const renderSources = () => {
        const sourceRows = (display && display.sources) || [];
        const same = (a, b) => text(a).replace(/\/+$/, '').toLowerCase() === text(b).replace(/\/+$/, '').toLowerCase();
        const addSources = async (urls, label) => {
          const result = await runSourceManage('add', { urls });
          if (actionSucceeded(result)) {
            flash(`${label}：已加入 ${result.added.length} 个源`, 'ok');
            schedule(() => void readStatus(), 900);
          } else {
            flash(`${label}：${actionOutcomeMessage(result)}`, 'bad');
          }
        };
        const missingPresets = DSU_PRESETS.filter((preset) => !sourceRows.some((row) => row && same(row.url, preset.url)));
        return h(React.Fragment, null,
          h('div', { className: 'dsu-sheet-head' },
            h('div', null,
              h('h2', { className: 'dsu-sheet-title' }, '插件源管理'),
              h('p', { className: 'dsu-sheet-sub' }, '这些索引供插件列表核对版本、查找兼容资产。一个源超时不会阻塞其它源。')),
            h('button', { type: 'button', className: 'dsu-x', 'aria-label': '关闭', onClick: () => setSheet(null) }, h(DsuIcon, { name: 'close', size: 15 }))),
          h('div', { className: 'dsu-sec first' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, `已配置的源 (${sourceRows.length})`),
              h('button', { type: 'button', className: 'dsu-act', disabled: retryingSources, onClick: () => void retrySources() }, retryingSources ? '正在重读…' : '重试全部')),
            retryingSources && sourceRows.length === 0 ? h('p', { className: 'dsu-msg dim' }, '正在读取插件源，索引较大时可能需要几秒…') : null,
            sourceRows.length > 0
              ? h('div', { className: 'dsu-src-list' }, sourceRows.map((row) => {
                  const url = text(row.url);
                  const title = localized(row.title) || text(row.title) || url;
                  const ok = row.reachable !== false && !row.error;
                  const removing = confirmSource === url;
                  const copied = sourceCopied === url;
                  return h('div', { key: url, className: 'dsu-src' },
                    h('div', { className: 'dsu-src-top' },
                      h('span', { className: `dsu-dot ${ok ? 'good' : 'bad'}` }),
                      h('span', { className: 'dsu-src-name', title }, title)),
                    h('div', { className: 'dsu-src-meta' },
                      h('span', null, ok ? `可读取 · ${Number(row.entries) || 0} 个插件` : '读取失败'),
                      row.stale ? h('span', null, '沿用上次缓存') : null,
                      row.fetchedAt ? h('span', null, `读取于 ${formatClock(row.fetchedAt)}`) : null),
                    h('div', { className: 'dsu-src-url', title: url }, url),
                    row.error ? h('div', { className: 'dsu-msg bad', style: { marginTop: '5px' } }, text(row.error)) : null,
                    h('div', { className: 'dsu-src-tools' },
                      !ok ? h('button', { type: 'button', className: 'dsu-act', disabled: retryingSources, onClick: () => void retrySources() }, '重试读取') : null,
                      !ok ? h('button', { type: 'button', className: 'dsu-act', onClick: () => copyText(buildSourcePrompt(row), `source:${url}`, '已复制诊断信息，可交给 DeepSeek 处理') }, copied ? '已复制诊断' : '复制诊断') : null,
                      h('button', { type: 'button', className: 'dsu-act warn', disabled: state.sourceBusy, onClick: async () => {
                        if (!removing) { setConfirmSource(url); schedule(() => setConfirmSource((current) => (current === url ? '' : current)), 3800); return; }
                        setConfirmSource('');
                        const result = await runSourceManage('remove', { url });
                        if (actionSucceeded(result)) {
                          flash(`已移除 ${title}`, 'ok');
                          schedule(() => void readStatus(), 900);
                        } else {
                          flash(`移除失败：${actionOutcomeMessage(result)}`, 'bad');
                        }
                      } }, state.sourceBusy ? '处理中…' : removing ? '再点一次确认移除' : '移除')));
                }))
              : null,
            state.sourceError ? h('p', { className: 'dsu-msg bad dsu-src-error' }, state.sourceError) : null),
          h('div', { className: 'dsu-sec' },
            h('div', { className: 'dsu-sec-title' }, '添加自定义源'),
            h('label', { className: 'dsu-addlabel', htmlFor: 'dsu-source-input' }, '索引地址、GitHub 仓库或 owner/repo', h('small', null, '支持一次粘贴多个')),
            h('textarea', { id: 'dsu-source-input', className: 'dsu-srcinput', rows: 3, value: sourceDraft, placeholder: 'https://example.com/index.json\nowner/repo\nhttps://github.com/owner/repo/tree/main/path/to/index.json', onChange: (event) => setSourceDraft(event.target.value) }),
            h('div', { className: 'dsu-addrow' },
              h('button', { type: 'button', className: 'dsu-btn accent', disabled: state.sourceBusy || !sourceDraft.trim(), onClick: async () => {
                const urls = sourceDraft.split(/\s+/).map((part) => part.trim()).filter(Boolean);
                const result = await runSourceManage('add', { urls });
                if (actionSucceeded(result)) {
                  setSourceDraft('');
                  flash(`已加入 ${result.added.length} 个源`, 'ok');
                  schedule(() => void readStatus(), 900);
                } else flash(`添加失败：${actionOutcomeMessage(result)}`, 'bad');
              } }, state.sourceBusy ? '正在写入…' : '添加源'),
              h('span', { className: 'dsu-msg dim' }, '自动补全 https；GitHub 仓库会展开为 raw 的 index.json。'),
              h('button', { type: 'button', className: 'dsu-act', onClick: () => { setSourceDraft(''); setSheet(null); } }, '关闭')),
            state.sourceError ? h('p', { className: 'dsu-msg bad', style: { marginTop: '7px' } }, state.sourceError) : null),
          h('div', { className: 'dsu-sec' },
            h('div', { className: 'dsu-sec-head' },
              h('span', { className: 'dsu-sec-title' }, '社区预设'),
              missingPresets.length > 0
                ? h('button', { type: 'button', className: 'dsu-act', disabled: state.sourceBusy, onClick: () => addSources(missingPresets.map((preset) => preset.url), '社区预设') }, `加入全部未添加 (${missingPresets.length})`)
                : h('span', { className: 'dsu-msg dim' }, '已全部添加')),
            h('div', { className: 'dsu-presets' }, DSU_PRESETS.map((preset) => {
              const added = !missingPresets.some((item) => item.id === preset.id);
              return h('button', { key: preset.id, type: 'button', className: `dsu-preset${added ? ' added' : ''}`, disabled: added || state.sourceBusy, title: preset.url, onClick: () => void addSources([preset.url], preset.name) },
                h('span', { className: 'dsu-preset-mark' }, preset.mark),
                h('span', { className: 'dsu-preset-main' },
                  h('span', { className: 'dsu-preset-name' }, preset.name, h('small', null, preset.note)),
                  h('span', { className: 'dsu-preset-desc' }, preset.desc)),
                h('span', { className: `dsu-preset-state${added ? '' : ' add'}` }, added ? '已添加' : '添加'));
            })),
            h('p', { className: 'dsu-set-note' }, '预设均为已验证的 format=1 索引；是否包含某个插件取决于该目录自身。全量索引较大，首次读取会慢一些。')),
        );
      };

      const renderRow = (item) => {
        const { row, name, origin, category, status, rawStatus, failed, total, disabledRuntime, from, to, hasNewer, displayNote, canUpgrade, isSelf, selfUpdateable, links, missing, optionalMissing, installable, blocked, needsAgent, unverified, checkIgnored, checkKey, unconfirmed, incomplete } = item;
        const open = openRows.has(name);
        const busy = (action) => state.actionBusy === `${name}:${action}`;
        const repairing = busy('repair');
        const repaired = item.repaired;
        const versionIgnored = text(row.note) === 'version-ignored';
        const pluginEnabled = row.enabled !== false;
        const canSetEnabled = supportsApi('setBundleEnabled');
        const canActOnSelf = !isSelf || selfUpdateable;
        const canRetrySelf =
          selfUpdateable &&
          rawStatus === 'failed' &&
          hasNewer &&
          text(row.note) === 'self-update-failed' &&
          supportsApi('updateBundle');
        // An incomplete install is a package problem, not a bad extension
        // mount: the direct fix is to reinstall the recorded target version
        // through the existing upgrade action (repair only remounts extensions).
        const canInstallDeps = supportsApi('installBundle');
        const canRepairApi = supportsApi('setPluginEnabled') || supportsApi('setBundleEnabled');
        const canReinstall =
          incomplete &&
          !repaired &&
          Boolean(to) &&
          canActOnSelf &&
          supportsApi('installBundle') &&
          supportsApi('removeBundle');
        const rollback = row.rollback && typeof row.rollback === 'object' && text(row.rollback.from) ? row.rollback : null;
        const rollbackSourceSupported = (text(row.category) || 'registry') === 'registry';
        const rollbackApiSupported =
          supportsApi('listVersions') &&
          supportsApi('installBundle') &&
          supportsApi('removeBundle');
        const rollbackSupported = rollbackSourceSupported && rollbackApiSupported;
        const rawCategory = text(row.category) || 'registry';
        const checkpointCapable = !isSelf && (['registry', 'alias', 'npm'].includes(rawCategory) || text(row.source).startsWith('github:'));
        const restorePoints = !isSelf && Array.isArray(row.restorePoints)
          ? row.restorePoints.filter((point) => point && typeof point.id === 'string' && typeof point.from === 'string')
          : [];
        const readyRestoreCount = restorePoints.filter((point) => point.status === 'ready' || point.status === 'restored').length;
        const restoreHint = readyRestoreCount > 0 ? `${readyRestoreCount} 个恢复点` : '';
        const baseRowHint = displayNote || (!isSelf && status === 'current' && rollback ? `可回滚至 ${text(rollback.from)}` : '');
        const rowHint = baseRowHint && restoreHint && ['current', 'updated'].includes(status)
          ? `${baseRowHint} · ${restoreHint}`
          : baseRowHint || restoreHint;
        const rollbackView = rollbackPanel && rollbackPanel.name === name ? rollbackPanel : null;
        const rollbackRunning = busy('rollback');
        const tone = status === 'failed' || status === 'incomplete' ? 'bad' : status === 'unconfirmed' ? 'warn' : status === 'current' || status === 'repaired' || status === 'updated' ? 'good' : status === 'skipped' || status === 'unknown' || status === 'ignored' || status === 'blocked' ? 'dim' : 'accent';
        const repo = safeHttpUrl(text(links.repository));
        const source = safeHttpUrl(text(links.source));
        const sourceText = text(links.sourceText);
        const runtimeProblems = ((row.runtime && row.runtime.rows) || []).filter((entry) => entry && (entry.phase === 'failed' || entry.diagnostic));
        const diagnostic = runtimeProblems.map((entry) => `${text(entry.moduleName) || text(entry.entryId)}${entry.diagnostic ? `: ${text(entry.diagnostic)}` : ` (${text(entry.phase) || 'failed'})`}`).join('\n');
        const normalized = item.normalized;
        const depTone = missing.length > 0 ? ' bad' : ' ok';
        const copyTag = `agent:${name}`;
        const selected = selectedNames.includes(name);
        const factNodes = [
          h('span', { key: 'deps', className: `dsu-fact${depTone}` }, missing.length > 0 ? `依赖缺失 ${missing.length} 项` : optionalMissing.length > 0 ? `依赖基本完整 · 可选 ${optionalMissing.length} 项未装` : h(React.Fragment, null, h(DsuIcon, { name: 'check', size: 12 }), '依赖完整')),
          total > 0 ? h('span', { key: 'ext', className: 'dsu-fact' }, disabledRuntime === total ? '插件未启用' : `${normalized} 个扩展正常${disabledRuntime > 0 ? ` · ${disabledRuntime} 个未启用` : ''}`) : null,
          text(item.deps && item.deps.dsh) ? h('span', { key: 'dsh', className: 'dsu-fact' }, `DSH ${text(item.deps.dsh)}`) : null,
          h('span', { key: 'origin', className: 'dsu-fact' }, `来源 ${origin === 'npm' ? 'npm' : origin === 'git' ? 'git' : '本地'}`),
        ];
        const powerButton = h('button', {
          key: 'set-enabled',
          type: 'button',
          className: `dsu-act dsu-power${pluginEnabled ? ' on' : ''}`,
          disabled: anyBusy || !canSetEnabled,
          'aria-pressed': pluginEnabled,
          'aria-busy': busy('set-enabled') || undefined,
          'aria-label': `${pluginEnabled ? '关闭' : '启用'} ${name}`,
          title: !canSetEnabled
            ? '当前 DSH 未提供插件启停接口，无法切换此插件状态'
            : pluginEnabled
              ? `当前已启用，点击关闭（停用）${name}${isSelf ? '；停用后更新器入口会隐藏，可在 DSH 的插件管理中重新启用' : ''}`
              : `当前已停用，点击启用 ${name}`,
          onClick: async () => {
            const outcome = await runAction(name, 'set-enabled', { enabled: !pluginEnabled });
            if (actionSucceeded(outcome)) {
              const nowEnabled = outcome.enabled === true;
              const deferred = outcome.application === 'restart-required' ? '，重启 DSH 后生效' : '';
              flash(`${nowEnabled ? '已启用' : '已关闭'} ${name}${deferred}`, 'ok');
            } else {
              flash(actionOutcomeMessage(outcome), 'bad');
            }
          },
        },
          h('span', { className: 'dsu-power-track', 'aria-hidden': 'true' }, h('span', { className: 'dsu-power-knob' })));
        const actionNodes = [];
        if ((canUpgrade || canRetrySelf || canReinstall) && canActOnSelf) {
          actionNodes.push(h('button', { key: 'up', type: 'button', className: 'dsu-act accent', disabled: anyBusy, title: canReinstall ? `重新安装 ${name}@${to}，修复不完整的安装目录` : isSelf ? `更新到 ${to}，由 DSH 热重载新版本；失败时保留原版本` : `${name} → ${to}`, onClick: async () => {
            const outcome = await runAction(name, 'upgrade');
            if (actionSucceeded(outcome)) {
              if (canReinstall) {
                flash(outcome.status === 'current'
                  ? `${name} 已是 ${to}，未执行重新安装；安装不完整的问题仍未解决`
                  : `已重新安装 ${name}@${to}`, outcome.status === 'current' ? 'bad' : 'ok');
              } else {
                flash(outcome.status === 'current' ? `${name} 已是最新版本，无需更新` : `已升级 ${name} 到 ${to}`, 'ok');
              }
            } else {
              flash(actionOutcomeMessage(outcome), 'bad');
            }
          } }, busy('upgrade') ? (canReinstall ? '正在重新安装…' : isSelf ? '正在更新并重载…' : '正在升级…') : canReinstall ? `重新安装 ${to}` : canRetrySelf ? '重试更新' : isSelf ? '更新并重载' : '升级到此版本'));
          if (!canReinstall) {
            actionNodes.push(h('button', { key: 'ignore-version', type: 'button', className: 'dsu-act', disabled: anyBusy, title: `忽略 ${name}@${to}；以后发布更新的版本仍会提示`, onClick: async () => {
              const outcome = await runAction(name, 'ignore-version', { version: to });
              toastOutcome(outcome, `已忽略 ${name} 的 ${to}，以后发布更新的版本仍会提示`);
            } }, busy('ignore-version') ? '正在忽略…' : '忽略此版本'));
          }
        }
        if ((unconfirmed || incomplete) && !repaired && canActOnSelf) {
          const rollbackFrom = rollback ? text(rollback.from) : '';
          const quickRollback = rollback && rollbackSupported && !isSelf && rollbackFrom
            ? h('button', {
                key: 'rollback-quick',
                type: 'button',
                className: 'dsu-act',
                disabled: anyBusy,
                title: `把 ${name} 从 ${text(rollback.to) || from || '当前版本'} 回滚到 ${rollbackFrom}；回滚后该版本会被暂缓更新，可随时恢复`,
                onClick: async () => {
                  const outcome = await runAction(name, 'rollback', { version: rollbackFrom });
                  if (actionSucceeded(outcome)) flash(`已将 ${name} 回滚到 ${rollbackFrom}`, 'ok');
                  else flash(`回滚失败：${actionOutcomeMessage(outcome)}`, 'bad');
                },
              }, busy('rollback') ? '正在回滚…' : '回滚旧版')
            : null;
          const recheck = h('button', {
            key: 'recheck',
            type: 'button',
            className: 'dsu-act accent',
            disabled: anyBusy,
            title: `重新读取 ${name} 的状态和更新结果，确认这次更新是否成功`,
            onClick: () => { void runCheck(); },
          }, running ? '正在检查…' : '重新检查');
          if (unconfirmed || !canReinstall) {
            actionNodes.push(recheck);
            if (quickRollback) actionNodes.push(quickRollback);
          } else {
            if (quickRollback) actionNodes.push(quickRollback);
            actionNodes.push(recheck);
          }
        }
        if (versionIgnored && canActOnSelf) {
          const held = text(row.ignoredVersion) || to;
          actionNodes.push(h('button', { key: 'restore-version', type: 'button', className: 'dsu-act accent', disabled: anyBusy, title: `恢复接收 ${name}@${held} 的升级提示`, onClick: async () => {
            const outcome = await runAction(name, 'restore-version', { version: held });
            toastOutcome(outcome, `已恢复 ${name} 的 ${held}，可以重新选择是否升级`);
          } }, busy('restore-version') ? '正在恢复…' : `恢复 ${held}`));
        }
        if (unverified && !checkIgnored && canActOnSelf) {
          actionNodes.push(h('button', { key: 'ignore-unverified', type: 'button', className: 'dsu-act', disabled: anyBusy, title: `忽略 ${checkKey} 的未核对提示；可在「已忽略」中恢复`, onClick: async () => {
            const outcome = await runAction(name, 'ignore-unverified', { version: from });
            toastOutcome(outcome, `已忽略 ${checkKey} 的未核对提示，可在「已忽略」中恢复`);
          } }, busy('ignore-unverified') ? '正在忽略…' : '忽略未核对'));
        }
        if (checkIgnored && canActOnSelf) {
          actionNodes.push(h('button', { key: 'restore-unverified', type: 'button', className: 'dsu-act accent', disabled: anyBusy, title: `恢复显示 ${checkKey} 的未核对提示`, onClick: async () => {
            const outcome = await runAction(name, 'restore-unverified', { version: from });
            toastOutcome(outcome, `已恢复显示 ${checkKey} 的未核对提示`);
          } }, busy('restore-unverified') ? '正在恢复…' : '恢复核对'));
        }
        if (checkpointCapable) {
          actionNodes.push(h('button', {
            key: 'checkpoint',
            type: 'button',
            className: 'dsu-act',
            disabled: anyBusy,
            title: `立即为 ${name}@${from || '当前版本'} 保存一个本地恢复点；不包含会话、凭据或插件数据`,
            onClick: async () => {
              const outcome = await runAction(name, 'checkpoint');
              toastOutcome(outcome, `已保存 ${name}@${from} 的本地恢复点`);
            },
          }, busy('checkpoint') ? '正在保存…' : '保存恢复点'));
        }
        actionNodes.push(h('button', {
          key: 'rollback',
          type: 'button',
          className: `dsu-act${rollbackView ? ' accent' : ''}`,
          disabled: isSelf || !rollbackSupported || anyBusy,
          title: isSelf ? '更新器自身只支持向新版本更新，不能回滚' : !rollbackApiSupported ? '当前 DSH 未提供回滚所需的版本查询或安装接口' : !rollbackSourceSupported ? '只有普通 npm 与 npm 别名安装可以回滚到已发布版本；本地、Git 和发布包安装没有可用的 npm 版本历史' : rollbackView ? '收起历史版本列表' : `查看 ${name} 早于 ${from || '当前版本'} 的所有已发布版本，并选择要回滚的版本`,
          'aria-expanded': Boolean(rollbackView),
          onClick: () => toggleRollbackOptions(name),
        }, busy('rollback-options') ? '正在读取版本…' : rollbackRunning ? '正在回滚…' : isSelf || !rollbackSupported ? '不可回滚' : rollbackView ? '收起回滚列表' : '回滚版本'));
        if (needsAgent) {
          actionNodes.push(h('button', { key: 'agent', type: 'button', className: 'dsu-act agent', title: translate('action.agentHint'), onClick: () => copyText(buildAgentPrompt(row, profileDir), copyTag, '已复制专属处理指令，粘贴给 DeepSeek 即可') }, h(DsuIcon, { name: 'copy', size: 12 }), copiedTag === copyTag ? '已复制处理指令' : '让 DeepSeek 处理'));
        }
        if (installable.length > 0 && canInstallDeps) {
          actionNodes.push(h('button', { key: 'deps', type: 'button', className: 'dsu-act warn', disabled: anyBusy, title: `安装：${installable.join('、')}`, onClick: async () => {
            const outcome = await runAction(name, 'install-deps');
            if (actionSucceeded(outcome)) flash(`已为 ${name} 安装缺失依赖`, 'ok');
            else flash(actionOutcomeMessage(outcome), 'bad');
          } }, busy('install-deps') ? '正在安装依赖…' : `安装缺失依赖 (${installable.length})`));
        }
        if (repo) actionNodes.push(h('a', { key: 'repo', className: 'dsu-act', href: repo, target: '_blank', rel: 'noreferrer noopener', title: repo }, '仓库', h(DsuIcon, { name: 'external', size: 11 })));
        else if (source) actionNodes.push(h('a', { key: 'source', className: 'dsu-act', href: source, target: '_blank', rel: 'noreferrer noopener', title: source }, '源', h(DsuIcon, { name: 'external', size: 11 })));
        const localTarget = text(links.localPath) || sourceText;
        if (localTarget) actionNodes.push(h('button', { key: 'local', type: 'button', className: 'dsu-act', title: `在文件管理器中显示：${localTarget}`, onClick: () => void runOpenPath(localTarget) }, '本地', h(DsuIcon, { name: 'external', size: 11 })));
        let rollbackNode = null;
        if (rollbackView) {
          const versions = Array.isArray(rollbackView.versions) ? rollbackView.versions : [];
          const needle = String(rollbackView.query || '').trim().toLowerCase();
          const visibleVersions = needle ? versions.filter((entry) => String(entry.version || '').toLowerCase().includes(needle)) : versions;
          const chosen = versions.find((entry) => entry.version === rollbackView.selected) || null;
          const compatibleCount = versions.filter((entry) => entry && entry.compatible !== false).length;
          const installed = rollbackView.installedVersion || from;
          rollbackNode = h('div', { className: 'dsu-rbpanel', role: 'region', 'aria-label': `回滚 ${name} 的版本选择` },
            h('div', { className: 'dsu-rbhead' },
              h('b', null, `回滚 ${name}`),
              rollbackView.loading ? h('span', { className: 'dsu-rbmeta' }, '正在查询…') : h('span', { className: 'dsu-rbmeta' }, `当前 ${installed} · 共 ${rollbackView.total || versions.length} 个更早版本`)),
            rollbackView.loading
              ? h('div', { className: 'dsu-rbnote' }, h('span', { className: 'dsu-spin' }), '正在从 npm 读取早于当前版本的全部历史版本…')
              : null,
            rollbackView.error ? h('div', { className: 'dsu-rberr', role: 'alert' }, rollbackView.error) : null,
            !rollbackView.loading && !rollbackView.error
              ? h(React.Fragment, null,
                  versions.length === 0
                    ? h('div', { className: 'dsu-rbempty' }, `npm 上没有找到早于 ${installed} 的可回滚版本。`)
                    : h(React.Fragment, null,
                        h('div', { className: 'dsu-rbtools' },
                          h('input', { type: 'search', className: 'dsu-rbsearch', value: rollbackView.query || '', placeholder: '筛选版本号，例如 1.2.3', 'aria-label': `筛选 ${name} 的历史版本`, disabled: rollbackRunning, onChange: (event) => setRollbackPanel((current) => (current && current.name === name ? { ...current, query: event.target.value } : current)) }),
                          h('span', { className: 'dsu-rbcount' }, needle ? `匹配 ${visibleVersions.length} / ${versions.length}` : `${compatibleCount} 个可选`)),
                        h('div', { className: 'dsu-rbnotes' }, `列表包含所有早于 ${installed} 的已发布版本（含预发布），不是 DSH 插件包的版本不可选。回滚时由 DSH 校验兼容性，不兼容时保持当前版本；回滚后 ${installed} 会被暂缓更新，可随时恢复。`),
                        h('div', { className: 'dsu-rblist', role: 'radiogroup', 'aria-label': `选择 ${name} 要回滚到的版本` },
                          visibleVersions.length === 0
                            ? h('div', { className: 'dsu-rbempty' }, needle ? '没有匹配的版本号，清空筛选即可查看全部旧版本。' : '没有可供回滚的旧版本。')
                            : visibleVersions.map((entry) => {
                                const compatible = entry.compatible !== false;
                                const active = rollbackView.selected === entry.version;
                                const reason = !compatible ? (entry.reason === 'not-bundle' ? '不是可安装的插件包' : '与当前 DSH 不兼容') : '';
                                return h('label', { key: entry.version, className: `dsu-rbopt${active ? ' on' : ''}${compatible ? '' : ' off'}` },
                                  h('input', { type: 'radio', name: `dsu-rb-${name}`, value: entry.version, checked: active, disabled: !compatible || rollbackRunning, onChange: () => setRollbackPanel((current) => (current && current.name === name ? { ...current, selected: entry.version } : current)) }),
                                  h('span', { className: 'dsu-rbver' }, `v${entry.version}`),
                                  entry.prerelease ? h('span', { className: 'dsu-rbtag' }, '预发布') : null,
                                  h('span', { className: `dsu-rbstate${compatible ? '' : ' off'}` }, compatible ? (active ? '已选择' : '可选') : reason));
                              })),
                        h('div', { className: 'dsu-rbfoot' },
                          h('span', { className: 'dsu-rbchosen' }, chosen ? `已选 v${chosen.version}` : '请在上方选择一个旧版本'),
                          h('span', { className: 'dsu-rbgrow' }),
                          h('button', { type: 'button', className: 'dsu-act', disabled: rollbackRunning, onClick: () => closeRollback(name) }, rollbackRunning ? '请稍候…' : '取消'),
                          h('button', { type: 'button', className: 'dsu-btn dsu-danger dsu-sm', disabled: anyBusy || !chosen || chosen.compatible === false, title: chosen ? `把 ${name} 从 ${installed} 回滚到 ${chosen.version}` : '先在列表中选择一个旧版本', onClick: async () => {
                            if (!chosen || chosen.compatible === false) return;
                            const targetVersion = chosen.version;
                            const outcome = await runAction(name, 'rollback', { version: targetVersion });
                            if (actionSucceeded(outcome)) {
                              closeRollback(name);
                              flash(`已将 ${name} 回滚到 ${targetVersion}；${installed} 已暂缓更新，可随时恢复`, 'ok');
                            } else {
                              const message = actionOutcomeMessage(outcome);
                              setRollbackPanel((current) => (current && current.name === name ? { ...current, error: message } : current));
                              flash(`回滚失败：${message}`, 'bad');
                            }
                          } }, rollbackRunning ? '正在回滚…' : chosen ? `确认回滚到 ${chosen.version}` : '确认回滚')))
                  )
              : null,
            rollbackView.error
              ? h('div', { className: 'dsu-rbfoot' },
                  h('span', { className: 'dsu-rbchosen' }, '没有更改任何插件'),
                  h('span', { className: 'dsu-rbgrow' }),
                  h('button', { type: 'button', className: 'dsu-act', disabled: anyBusy, onClick: () => closeRollback(name) }, '关闭'),
                  h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: anyBusy, onClick: () => void loadRollbackOptions(name) }, anyBusy ? '正在重试…' : '重试'))
              : null);
        }
        const restorePointNode = restorePoints.length > 0
          ? h('section', { className: 'dsu-restores', 'aria-label': `${name} 的本地恢复点` },
              h('div', { className: 'dsu-rhead' },
                h('b', null, '本地恢复点'),
                h('span', { className: 'dsu-rbmeta' }, `本地最多保留 8 个 · 当前 ${restorePoints.length} 个`)),
              h('p', { className: 'dsu-rnote' }, '升级或回滚前自动保存已安装的插件文件与配置声明；不包含会话、凭据或插件数据。更新失败会先自动尝试还原；也可以手动还原到任意可用恢复点，还原前会先备份当前版本。'),
              h('div', { className: 'dsu-rlist' }, restorePoints.map((point) => {
                const stateLabel = point.status === 'restored' ? '上次已恢复' : point.status === 'needs-recovery' ? '需要恢复' : '可还原';
                const actionLabel = ({ update: '更新保护', rollback: '回滚保护', safety: '手动保护', restore: '还原保护' })[point.action] || '保护点';
                const kindLabel = ({ registry: 'npm', alias: 'npm 别名', release: 'Release 包', git: 'Git', local: '本地' })[point.kind] || text(point.kind);
                const bytes = Number(point.bytes) || 0;
                const size = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${bytes} B`;
                const sameTarget = point.from === point.to;
                const restoring = busy('restore-point');
                const deleting = busy('delete-restore');
                return h('div', { key: point.id, className: 'dsu-ritem' },
                  h('div', { className: 'dsu-rmain' },
                    h('b', null, `v${point.from}`),
                    !sameTarget && text(point.to) ? h(React.Fragment, null, h('span', { className: 'dsu-rarrow' }, '→'), h('b', null, `v${point.to}`)) : null,
                    h('span', { className: `dsu-rtag ${point.status || 'ready'}` }, stateLabel)),
                  h('div', { className: 'dsu-rmeta' },
                    h('span', null, `${actionLabel} · ${kindLabel}`),
                    h('span', null, `${text(point.files) || '0'} 个文件 · ${size}`),
                    h('span', null, formatWhen(point.createdAt)),
                    Array.isArray(point.declarations) && point.declarations.length > 0 ? h('span', null, `配置声明：${point.declarations.join('、')}`) : null),
                  h('div', { className: 'dsu-ractions' },
                    h('button', {
                      type: 'button',
                      className: 'dsu-act accent',
                      disabled: anyBusy,
                      title: `先备份当前版本，再还原已校验的 ${name}@${point.from}；不会还原会话、凭据或插件数据`,
                      onClick: async () => {
                        const outcome = await runAction(name, 'restore-point', { id: point.id });
                        if (actionSucceeded(outcome)) {
                          const same = outcome.status === 'restore-current';
                          flash(same
                            ? `${name} 当前已是 ${outcome.to}，无需重复还原；恢复点已标记为已恢复`
                            : `已把 ${name} 从 ${outcome.from} 还原到 ${outcome.to}${outcome.restartRequired ? '；重启 DSH 后生效' : ''}；原版本已暂缓更新，可随时恢复`, 'ok');
                        } else flash(`还原失败：${actionOutcomeMessage(outcome)}`, 'bad');
                      },
                    }, restoring ? '正在还原…' : point.status === 'restored' ? '再次还原' : point.status === 'needs-recovery' ? '重试恢复' : '还原到此版本'),
                    h('button', {
                      type: 'button',
                      className: 'dsu-act danger',
                      disabled: anyBusy || deleting,
                      title: point.status === 'needs-recovery'
                        ? '需要恢复的恢复点会先二次确认再丢弃；丢弃不会改动当前安装'
                        : `删除 ${name}@${point.from} 的这个本地备份，不影响当前安装`,
                      onClick: async () => {
                        if (point.status === 'needs-recovery' && confirmDiscard !== point.id) {
                          setConfirmDiscard(point.id);
                          if (discardTimer.current) clearTimeout(discardTimer.current);
                          discardTimer.current = schedule(() => setConfirmDiscard(null), 5000);
                          flash(`再次点击确认丢弃 ${name}@${point.from} 的失败恢复点；当前安装不会被修改`, 'bad');
                          return;
                        }
                        if (discardTimer.current) clearTimeout(discardTimer.current);
                        setConfirmDiscard(null);
                        const outcome = await runAction(name, 'delete-restore', {
                          id: point.id,
                          force: point.status === 'needs-recovery',
                        });
                        toastOutcome(outcome, `已删除 ${name}@${point.from} 的本地恢复点`);
                      },
                    }, deleting ? '正在删除…' : point.status === 'needs-recovery' && confirmDiscard === point.id ? '确认丢弃' : point.status === 'needs-recovery' ? '放弃并删除' : '删除')));
              })),
              h('p', { className: 'dsu-rdesc' }, '恢复点只是受校验的本地备份，不代表每次更新都能事务化回退。重装旧包后扩展由 DSH 重新加载；若只能恢复文件，会明确提示重启。'))
          : null;
        const detail = open ? h('div', { className: 'dsu-detail' },
          text(row.description) ? h('p', { className: 'dsu-desc' }, text(row.description)) : null,
          h('div', { className: 'dsu-facts' }, factNodes),
          isSelf && selfUpdateable ? h('div', { className: 'dsu-msg dim', style: { margin: '9px 0 0' } }, '这是 npm 安装的更新器本体：只有它可以替换自身，升级由 DSH 热重载；安装或激活失败时宿主保留原版本并在这里显示原因。本地或 Git 源码版不会自动覆盖。') : null,
          rollback ? h('div', { className: 'dsu-msg dim', style: { margin: '9px 0 0' } }, `上次通过本面板从 ${rollback.from} 更新到了 ${rollback.to}。也可以在「回滚版本」里选择其它历史版本；回滚后当前版本会被暂缓更新，可随时恢复。`) : null,
          h('div', { className: 'dsu-actrow' }, actionNodes),
          rollbackNode,
          restorePointNode,
          diagnostic ? h('div', { className: 'dsu-diag' }, diagnostic) : null,
          (failed > 0 && !repaired && canRepairApi) || repaired
            ? h('div', { className: `dsu-repair${repaired ? ' done' : ''}` },
                h('div', { className: 'dsu-repair-top' },
                  h('span', { className: 'dsu-repair-title' }, h(DsuIcon, { name: repaired ? 'check' : 'wrench', size: 13 }), repaired ? '修复完成' : '修复这个插件'),
                  h('span', { className: 'dsu-repair-tag' }, repaired ? '已处理' : '仅影响此插件')),
                repaired
                  ? h(React.Fragment, null,
                      h('div', { className: 'dsu-repair-diag' }, h('span', { className: 'rdot' }), `重新挂载成功：${name} 的 ${Array.isArray(state.lastAction.rows) && state.lastAction.rows.length ? state.lastAction.rows.length : Math.max(1, failed || 1)} 个扩展已恢复加载，其它插件不受影响。`),
                      h('div', { className: 'dsu-repair-actions' }, h('button', { type: 'button', className: 'dsu-act', onClick: () => toggleOpen(name) }, '收起')))
                  : h(React.Fragment, null,
                      h('div', { className: 'dsu-repair-diag' }, h('span', { className: 'rdot' }), `${failed} 个扩展没有加载。插件本体已安装，先重新启用这个扩展，同时刷新它的加载状态并检查依赖是否完整。`),
                      h('div', { className: 'dsu-step' },
                        h('span', { className: 'dsu-step-num' }, '1'),
                        h('div', { className: 'dsu-step-text' },
                          h('b', null, `重新挂载未加载的扩展（${failed} 个）`),
                          h('span', null, '依次停用再启用加载失败的扩展，重新读取加载状态；不重装插件，也不清空它的数据。'))),
                      h('div', { className: 'dsu-repair-actions' },
                        h('button', { type: 'button', className: 'dsu-btn warn', disabled: anyBusy, onClick: async () => {
                          const outcome = await runAction(name, 'repair');
                          if (actionSucceeded(outcome)) flash(`已重新挂载 ${name} 的扩展`, 'ok');
                          else flash(actionOutcomeMessage(outcome), 'bad');
                        } }, repairing ? h(React.Fragment, null, h('span', { className: 'dsu-spin' }), ' 正在重新挂载…') : `重新挂载这 ${failed} 个扩展`),
                        h('span', { className: 'dsu-repair-alt' }, '暂不处理', h('span', { style: { margin: '0 5px' } }, '·'), '若没有失败扩展但加载异常，会改为重新启用整个插件。'))))
            : null,
        ) : null;

        return h('div', { key: name, 'data-name': name, className: `dsu-item${open ? ' open' : ''}` },
          h('div', { className: `dsu-row${open ? ' open' : ''}${status === 'current' || status === 'repaired' || status === 'updated' ? ' quiet' : ''}${pickMode ? ' picking' : ''}`,
            onClick: (event) => { if (event.target && event.target.closest && event.target.closest('button,a,input,select,label')) return; toggleOpen(name); } },
            h('span', { className: 'dsu-pkcell' }, pickMode ? h('input', { type: 'checkbox', 'aria-label': `选择 ${name} 卸载`, checked: selected, disabled: isSelf, onChange: () => toggleUninstall(name) }) : null),
            h('span', { className: 'dsu-origin-host' },
              h('span', { className: `dsu-origin ${origin}` }, origin),
              h('button', { type: 'button', className: 'dsu-namebtn', title: `${name} · ${open ? '收起插件详情' : '点击展开插件详情'}`, 'aria-expanded': open, onClick: () => toggleOpen(name) },
                h('span', { className: 'dsu-name-text' }, name),
                h(DsuIcon, { name: open ? 'up' : 'down', size: 12, className: 'dsu-chev' }))),
            h('span', { className: `dsu-health${(failed > 0 || item.pendingRuntime > 0) && !repaired ? ' bad' : ''}` }, failed > 0 && !repaired
              ? `${failed} 个扩展未加载`
              : total > 0
                ? (disabledRuntime === total
                  ? '未启用'
                  : item.pendingRuntime > 0
                    ? `${normalized} 个正常 · ${item.pendingRuntime} 个加载中${disabledRuntime > 0 ? ` · ${disabledRuntime} 个未启用` : ''}`
                    : disabledRuntime > 0
                      ? `${normalized} 个正常 · ${disabledRuntime} 个未启用`
                      : `${normalized} 个扩展正常`)
                : total === 0 ? '无扩展入口' : ''),
            h('span', { className: 'dsu-vers' },
              h('span', { className: 'dsu-vcur' }, from || '—'),
              canUpgrade ? h(React.Fragment, null, h('span', { className: 'dsu-arrow', 'aria-hidden': 'true' }, '→'), h('span', { className: 'dsu-vto' }, to)) : null),
            h('span', { className: `dsu-status tone-${tone}` },
              h('span', { className: 'dsu-sline' }, h('span', { className: `dsu-dot ${tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : tone === 'accent' ? 'accent' : 'dim'}` }), h('span', { className: 'dsu-txt' }, versionIgnored || checkIgnored ? statusText('ignored') : statusText(status))),
              rowHint ? h('span', { className: 'dsu-snote' }, rowHint,
                needsRestartNotice(rowHint) ? h(React.Fragment, null, ' ', restartButton('row', 'dsu-restart-inline')) : null) : null),
            h('span', { className: 'dsu-powercell' }, powerButton),
          ),
          detail,
        );
      };

      const errors = Array.isArray(display && display.errors) ? display.errors.filter((row) => row && !row.ignored) : [];
      const warningRows = errors.filter((row) => text(row.severity) === 'warning');
      const errorRows = errors.filter((row) => text(row.severity) !== 'warning');
      const renderErrorGroup = (list, warning) => list.length === 0 ? null : h('div', { className: `dsu-errors${warning ? ' warn' : ''}` },
        h('div', { className: 'dsu-err-head' }, warning ? `提示 ${list.length}` : `检测到 ${list.length} 个问题`, h('span', { className: 'dsu-msg dim' }, '可在下一轮检查中重试')),
        list.map((row) => h('div', { className: 'dsu-err', key: `${text(row.key)}:${text(row.target)}` },
          h('span', { className: 'dsu-err-dot' }),
          h('div', { className: 'dsu-err-body' },
            h('div', { className: 'dsu-err-line' }, `${translateOr(`stage.${text(row.stage)}`, text(row.stage))} · ${text(row.target)}`),
            h('div', { className: 'dsu-err-msg' }, text(row.message) || text(row.detail)),
            row.hint ? h('div', { className: 'dsu-msg dim' }, text(row.hint)) : null),
          h('div', { className: 'dsu-err-actions' },
            String(text(row.stage)).startsWith('github') || String(text(row.stage)).startsWith('source')
              ? h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', onClick: () => { if (String(text(row.stage)).startsWith('source')) void retrySources(); else void runCheck(); } }, '重试')
              : null,
            h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: Boolean(state.ackBusy), onClick: () => void runAck('ignore', text(row.key)) }, state.ackBusy === text(row.key) ? '忽略中…' : '忽略')))));

      const header = h('div', { className: 'dsu-head' },
        h('div', { className: 'dsu-head-left' },
          h('span', { className: 'dsu-mark' }, h(UpdaterMark, { size: 36 })),
          h('div', null,
            h('h1', { className: 'dsu-h1' }, translate('panel.title')),
            h('p', { className: 'dsu-sub' }, translate('panel.subtitle')))),
        h('div', { className: 'dsu-head-actions' },
          h('span', { className: 'dsu-last' }, `上次检查 ${formatWhen(display && display.finishedAt)}`),
          h('button', { type: 'button', className: 'dsu-btn soft', onClick: () => openSheet('settings') }, h(DsuIcon, { name: 'sliders', size: 14 }), '同步与自检'),
          h('button', { type: 'button', className: 'dsu-btn soft', onClick: () => openSheet('sources') }, h(DsuIcon, { name: 'layers', size: 14 }), '插件源'),
          h('button', { type: 'button', className: 'dsu-btn soft', disabled: running, onClick: () => void runCheck() }, running ? h('span', { className: 'dsu-spin' }) : h(DsuIcon, { name: 'refresh', size: 14 }), running ? '检查中…' : translate('panel.check'))));

      React.useEffect(() => {
        if (!sheet) return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setSheet(null);
          }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, [sheet]);

      return h('div', { className: 'dshu-page dsu-shell' },
        h('style', null, CSS),
        header,
        autoReloading ? h('div', { className: 'dsu-banner' }, h('span', { className: 'dsu-spin' }), '操作完成，正在自动刷新页面以加载最新状态…') : null,
        h('div', { className: 'dsu-bar' },
          h('div', { className: 'dsu-filters' }, CHIPS.map(([key, label, tone]) => h('button', { key, type: 'button', className: `dsu-chip${filter === key ? ' on' : ''}`, 'aria-pressed': filter === key, onClick: () => commit({ filter: key, page: 1 }) },
            tone ? h('span', { className: `dsu-dot ${tone}` }) : null, label, h('b', null, counts[key])))),
          h('div', { className: 'dsu-bar-right' },
            h('label', { className: 'dsu-pick' }, '排序',
              h('select', { className: 'dsu-select', value: state.sortMode || 'default', 'aria-label': '排序方式', onChange: (event) => commit({ sortMode: event.target.value, page: 1 }) },
                SORT_MODES.map((mode) => h('option', { key: mode, value: mode }, translateOr(`panel.sort.${mode}`, mode))))),
            h('button', { type: 'button', className: `dsu-btn ${upgradeRunning ? '' : 'accent'}`, disabled: anyBusy || pickMode || !supportsApi('updateBundle') || counts.upgrade === 0 && !upgradeAll, onClick: () => void upgradeAllWithFeedback(), title: !supportsApi('updateBundle') ? '当前 DSH 未提供必要的升级接口' : pickMode ? '正在卸载模式中，退出后再升级' : '逐个升级所有有新版本的插件' }, upgradeRunning ? h('span', { className: 'dsu-spin' }) : null, upgradeRunning ? '正在升级…' : `${translateOr('panel.upgradeAll', '一键升级')} (${Object.values(viewAll).filter((item) => item.canUpgrade && !item.isSelf).length})`),
            h('button', { type: 'button', className: `dsu-btn dsu-bulk${pickMode ? ' on' : ''}`, disabled: anyBusy || !supportsApi('removeBundle'), title: !supportsApi('removeBundle') ? '当前 DSH 未提供卸载接口' : pickMode ? '退出卸载模式' : '卸载插件：点开后勾选要卸载的插件', 'aria-label': pickMode ? '退出卸载模式' : '卸载插件', 'aria-pressed': pickMode, onClick: () => { setConfirmKill(null); commit(pickMode ? { pickMode: false, selected: [] } : { pickMode: true, selected: [], preview: null, previewDismissed: false, accountError: null }); } }, h(DsuIcon, { name: pickMode ? 'close' : 'retire', size: 13 }), pickMode ? '退出' : '卸载'))),
        running ? h('div', { className: 'dsu-banner' }, h('span', { className: 'dsu-spin' }), running && display && display.phase ? `正在检查… ${text(display.phase)}` : '正在检查插件与插件源…') : null,
        upgradeRunning ? h('div', { className: 'dsu-banner dsu-taskbar', role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'dsu-spin', 'aria-hidden': 'true' }),
          h('div', { className: 'dsu-task-copy' },
            h('span', { className: 'dsu-task-title' }, upgradeCancelRequested ? '正在停止批量升级…' : '正在逐个升级插件'),
            h('span', { className: 'dsu-task-detail' }, upgradeAll && upgradeAll.running ? `已完成 ${upgradeDone} / ${upgradeTotal}${upgradeCurrent ? ` · 当前 ${upgradeCurrent}` : ''}` : '正在准备第一项…'),
            h('span', { className: 'dsu-task-note' }, upgradeCancelRequested ? '当前插件完成或恢复后停止；其余插件保持原版本。' : '每次只处理一个插件，先保存恢复点；失败会先尝试还原。')),
          h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: Boolean(state.upgradeCancelBusy) || !(upgradeAll && upgradeAll.running) || upgradeCancelRequested, title: '不会强行中断正在进行的安装；当前插件完成或恢复后停止批量操作', onClick: () => void cancelUpgradeAllWithFeedback() }, upgradeCancelRequested ? '正在停止…' : state.upgradeCancelBusy ? '正在发送…' : '停止后续')) : null,
        state.error ? h('div', { className: 'dsu-errors' }, h('div', { className: 'dsu-err-head' }, '操作遇到问题'), h('div', { className: 'dsu-err' }, h('span', { className: 'dsu-err-dot' }), h('div', { className: 'dsu-err-body' }, h('div', { className: 'dsu-err-msg' }, state.error)))) : null,
        state.openError ? h('div', { className: 'dsu-errors', role: 'alert' }, h('div', { className: 'dsu-err-head' }, '未能打开本地位置'), h('div', { className: 'dsu-err' }, h('span', { className: 'dsu-err-dot' }), h('div', { className: 'dsu-err-body' }, h('div', { className: 'dsu-err-msg' }, state.openError), state.openErrorPath ? h('div', { className: 'dsu-msg dim' }, state.openErrorPath) : null))) : null,
        renderErrorGroup(errorRows, false),
        renderErrorGroup(warningRows, true),
        h('div', { className: 'dsu-card' },
          h('div', { className: 'dsu-list-head' },
            h('input', { type: 'checkbox', className: 'dsu-check', disabled: !supportsApi('removeBundle'), 'aria-label': pickMode ? '全选或取消全选当前页可卸载插件' : '进入批量卸载模式', title: !supportsApi('removeBundle') ? '当前 DSH 未提供卸载接口' : pickMode ? '全选或取消全选当前页' : '进入批量卸载模式', checked: pickMode && allVisibleSelected, onChange: (event) => { const on = event.target.checked; setConfirmKill(null); if (!pickMode) { commit({ pickMode: true, selected: on ? selectableRows.map((item) => item.name) : [], preview: null, previewDismissed: false, accountError: null }); return; } const next = new Set(selectedNames); for (const item of selectableRows) { if (on) next.add(item.name); else next.delete(item.name); } commit({ selected: Array.from(next) }); } }),
            h('span', { className: 'dsu-th name' }, '名称'),
            h('span', { className: 'dsu-th ext' }, '扩展'),
            h('span', { className: 'dsu-th ver' }, '版本'),
            h('span', { className: 'dsu-th st' }, '状态'),
            h('span', { className: 'dsu-th power' }, '开关')),
          pickMode ? h('div', { className: 'dsu-pickbar' },
            h('span', null, '卸载模式：', h('b', null, `已选 ${selectedNames.length} 个插件`), ' · 勾选要卸载的插件，再点确认。',
              hiddenSelectedCount > 0
                ? h('span', { className: 'dsu-msg bad' }, ` 另有 ${hiddenSelectedCount} 个已选项不在当前筛选或页，仍会计入本次批量操作。`)
                : null),
            h('div', { className: 'dsu-pickbar-actions' },
              h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: state.actionBusy, title: selectedNames.length > 0 ? '清空全部已选项' : '选择所有筛选结果与分页中的可卸载插件', onClick: () => commit({ selected: selectedNames.length > 0 ? [] : viewAll.filter((item) => !item.isSelf).map((item) => item.name) }) }, selectedNames.length > 0 ? '取消全选' : '全选全部'),
              h('button', { type: 'button', className: 'dsu-btn dsu-danger dsu-sm', disabled: Boolean(state.actionBusy) || selectedNames.length === 0, onClick: () => void uninstallSelected() }, state.actionBusy && String(state.actionBusy).endsWith(':uninstall') ? '正在卸载…' : confirmKill === '__batch__' ? `确认卸载 (${selectedNames.length})` : `卸载所选 (${selectedNames.length})`),
              h('button', { type: 'button', className: 'dsu-btn soft dsu-sm', disabled: Boolean(state.actionBusy), onClick: () => commit({ pickMode: false, selected: [] }) }, '取消'))) : null,
          running && rows.length === 0 && !display ? h('div', { className: 'dsu-empty' }, h(DsuIcon, { name: 'refresh', size: 26 }), translate('panel.loadingList')) : null,
          rows.length === 0 && display && !running ? h('div', { className: 'dsu-empty' }, h(DsuIcon, { name: 'layers', size: 26 }), translate('panel.empty')) : null,
          sorted.length === 0 && rows.length > 0 ? h('div', { className: 'dsu-empty' }, h(DsuIcon, { name: filter === 'upgrade' ? 'check' : 'layers', size: 26 }), filter === 'upgrade' ? '当前没有可更新的插件。' : '这个筛选下没有插件。') : null,
          grouped.map((group) => h('div', { key: group.key, className: 'dsu-group' },
            h('div', { className: 'dsu-group-head' }, group.title, h('span', { className: 'dsu-group-count' }, String(group.items.length)), h('span', { className: 'dsu-group-note' }, '· ' + group.note)),
            group.items.map((item) => renderRow(item)))),
          rows.length > 0 || updaterVersion ? h(React.Fragment, null,
            rows.length > 0 ? h('div', { className: 'dsu-foot' },
              h('span', { className: 'dsu-footinfo' }, `共 ${rows.length} 个插件 ·`, filter === 'all' && sorted.length === rows.length ? ` 当前显示 ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, sorted.length)}` : ` 当前筛选 ${sorted.length} 个`),
              h('span', { className: 'dsu-pk-grow' }),
              h('label', { className: 'dsu-pick' }, '每页',
                h('select', { className: 'dsu-select', value: pageSize, 'aria-label': '每页数量', onChange: (event) => commit({ pageSize: Number(event.target.value), page: 1 }) }, PAGE_SIZES.map((size) => h('option', { key: size, value: size }, `${size} 条`)))),
              h('span', { className: 'dsu-msg dim' }, `第 ${page} / ${totalPages} 页`),
              totalPages > 1 ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'dsu-pgbtn', disabled: page <= 1, onClick: () => commit({ page: page - 1 }) }, '上一页'),
                h('button', { type: 'button', className: 'dsu-pgbtn', disabled: page >= totalPages, onClick: () => commit({ page: page + 1 }) }, '下一页')) : null) : null,
            updaterVersion ? h('div', { className: 'dsu-versionbar', 'aria-label': '更新器版本信息', title: updaterVersionMismatch ? `磁盘已安装 v${installedUpdaterVersion.replace(/^v/i, '')}，当前 DSH 进程仍运行 v${updaterVersion.replace(/^v/i, '')}。完全退出并重新打开 DSH 后加载新版本。` : '当前正在运行并绘制这个面板的 dsh-panel-updater 版本' },
              h('span', { className: 'dsu-versionname' }, 'dsh-panel-updater'),
              h('span', { className: 'dsu-versiondot', 'aria-hidden': 'true' }),
              updaterVersionMismatch
                ? h(React.Fragment, null,
                    h('span', { className: 'dsu-versionnum' }, `已安装 v${installedUpdaterVersion.replace(/^v/i, '')} · 运行中 v${updaterVersion.replace(/^v/i, '')} · 重启 DSH 后加载`),
                    restartButton('version', 'dsu-restart-inline'))
                : h('span', { className: 'dsu-versionnum' }, `v${updaterVersion.replace(/^v/i, '')}`)) : null) : null),
        sheet ? h('div', { className: 'dsu-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': sheet === 'settings' ? '同步与自检' : '插件源管理', onMouseDown: (event) => { if (event.target === event.currentTarget) setSheet(null); } },
          h('div', { className: 'dsu-scrim', onClick: () => setSheet(null) }),
          h('div', { className: 'dsu-sheet' }, sheet === 'settings' ? renderSettings() : renderSources())) : null,
        notice ? h('div', { className: `dsu-toast${notice.tone === 'bad' ? ' bad' : notice.tone === 'info' ? ' info' : ''}`, role: 'status' }, h(DsuIcon, { name: notice.tone === 'bad' ? 'close' : notice.tone === 'info' ? 'refresh' : 'check', size: 15 }), h('span', null, notice.text), notice.restart ? restartButton('toast', 'dsu-restart-toast') : null, h('button', { type: 'button', className: 'dsu-toast-close', 'aria-label': '关闭提示', onClick: () => setNotice(null) }, '×')) : null,
      );
    }
