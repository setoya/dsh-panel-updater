    const describe = (error) => {
      const status = error && error.status;
      if (status === 401) return translate('error.unauthorized');
      if (status === 503) return translate('error.sessionUnavailable');
      return error instanceof Error ? error.message : text(error);
    };

    /** Read JSON without letting a proxy HTML page masquerade as an empty report. */
    const readJson = async (response) => {
      try {
        const raw = await response.text();
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    };

    /** POST one JSON document and return the parsed answer. */
    const postJson = async (url, payload) => {
      const init = payload === undefined
        ? { method: 'POST' }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          };
      const response = await fetch(url, init);
      const body = await readJson(response);
      if (!response.ok || !body?.ok) {
        const failure = new Error(
          text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`),
        );
        failure.status = response.status;
        throw failure;
      }
      // Callers use this to tell "accepted (202)" from "already running (200)".
      body.httpStatus = response.status;
      return body;
    };

    /**
     * Fetch with a small backoff. The Host blocks its event loop while a check
     * runs, which can close an idle keep-alive socket exactly when the panel
     * asks for the next report; the request then fails at the socket level even
     * though the route is healthy. Only reads are retried — a POST may already
     * have been applied.
     */
    const fetchRead = async (url, init, attempts = 3) => {
      let lastError;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        try {
          return await fetch(url, init);
        } catch (error) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
      }
      throw lastError;
    };

    /** The result statuses each Host action is allowed to report. */
    const ACTION_STATUSES = {
      upgrade: ['updated', 'current', 'reinstalled'],
      repair: ['repaired', 'remounted'],
      'install-deps': ['installed', 'not-installable'],
      uninstall: ['uninstalled'],
      rollback: ['rolled-back'],
      'rollback-options': ['listed'],
      checkpoint: ['checkpointed'],
      'delete-restore': ['restore-deleted'],
      'restore-point': ['restored-point', 'restore-current'],
      'ignore-version': ['ignored'],
      'restore-version': ['restored'],
      'ignore-unverified': ['ignored'],
      'restore-unverified': ['restored'],
      'set-enabled': ['enabled', 'disabled'],
    };
    const APPLIED_APPLICATIONS = new Set(['applied', 'restart-required']);

    const actionFailure = (name, action, status, message, extra = {}) => ({
      ...extra,
      ok: false,
      name,
      action,
      status: status || 'invalid-result',
      error: message,
    });

    /**
     * Never infer success from a missing or malformed action result. The Host
     * still sends legacy result objects without `name`/`action`, but `ok:true`
     * and a status valid for the requested action are mandatory.
     */
    const normalizeActionResult = (name, action, raw) => {
      const allowed = ACTION_STATUSES[action];
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return actionFailure(name, action, 'invalid-result',
          '服务器没有返回可核实的操作结果；本次操作未确认成功，请检查插件当前状态后再试。');
      }
      const status = typeof raw.status === 'string' ? raw.status : '';
      if (raw.ok !== true) {
        const reason = typeof raw.error === 'string' && raw.error
          ? raw.error
          : status === 'unsupported'
            ? '当前 DSH 不支持这项操作。'
            : `宿主未确认操作成功${status ? `（${status}）` : ''}。`;
        return actionFailure(name, action, status || 'failed', reason, { ...raw, ok: false, name, action, error: reason });
      }
      // A contradictory payload must never turn into a green success toast.
      const contradictoryError = text(raw.error);
      if (contradictoryError) {
        return actionFailure(name, action, status || 'failed',
          `宿主返回了矛盾的操作结果（错误：${contradictoryError}），本次操作未确认成功。`,
          { ...raw, ok: false, name, action, error: contradictoryError });
      }
      if (!allowed || !allowed.includes(status)) {
        return actionFailure(name, action, status || 'invalid-result',
          `服务器返回了无法识别的操作状态${status ? `（${status}）` : ''}，未确认操作成功。`,
          { ...raw, ok: false, name, action });
      }
      const rows = Array.isArray(raw.rows) ? raw.rows : [];
      const rowFailures = rows.filter((row) => row && (
        row.error
        || row.ok === false
        || (typeof row.application === 'string' && !APPLIED_APPLICATIONS.has(row.application))
      ));
      if (rowFailures.length > 0) {
        const details = rowFailures.slice(0, 2).map((row) => {
          const label = text(row.name) || text(row.moduleName) || text(row.entryId) || '项目';
          const reason = text(row.error) || text(row.reason) || text(row.application) || '未完成';
          return `${label}：${reason}`;
        }).join('；');
        return actionFailure(name, action, 'partial',
          `只有部分项目成功（${rows.length - rowFailures.length}/${rows.length}）：${details}`,
          { ...raw, ok: false, name, action });
      }
      if (typeof raw.application === 'string' && !APPLIED_APPLICATIONS.has(raw.application)) {
        const reason = raw.application === 'cancelled'
          ? '操作被宿主取消，未应用更改。'
          : raw.application === 'overridden'
            ? '更改已被其它操作覆盖，未应用本次结果。'
            : `宿主未应用更改（${raw.application}）。`;
        return actionFailure(name, action, raw.application, reason, { ...raw, ok: false, name, action });
      }
      return { ...raw, ok: true, name: raw.name ?? name, action: raw.action ?? action };
    };

    /** A report the panel can render without crashing or resurrecting old rows. */
    const validStatusReport = (report) => Boolean(
      report && typeof report === 'object' && !Array.isArray(report)
      && Array.isArray(report.plugins)
      && (report.sources === undefined || Array.isArray(report.sources))
      && (report.errors === undefined || Array.isArray(report.errors)),
    );

    const requireStatusReport = (body, subject = '状态') => {
      if (validStatusReport(body && body.report)) return body.report;
      const error = new Error(`服务器没有返回有效的${subject}报告；本次结果未确认，已清除过期列表。`);
      error.invalidReport = true;
      throw error;
    };

    /** One GET of the current report. */
    const readStatus = async () => {
      const request = ++latestStatusRead;
      const ticket = beginReportRequest();
      try {
        const response = await fetchRead(STATUS_URL, { headers: { accept: 'application/json' } });
        const body = await readJson(response);
        if (!response.ok || !body?.ok) {
          const failure = new Error(
            text(body?.error) || (body ? `HTTP ${response.status}` : `服务器返回了无法解析的响应（HTTP ${response.status}）`),
          );
          failure.status = response.status;
          throw failure;
        }
        const report = requireStatusReport(body);
        if (request !== latestStatusRead) return null;
        const clear = store.errorSource === 'status' ? { error: null, errorSource: null } : {};
        const accepted = commit({
          request: ticket,
          report,
          retryingSources: Boolean(report.retryingSources),
          ...clear,
        });
        return accepted ? report : null;
      } catch (error) {
        if (request !== latestStatusRead) return null;
        commit({
          request: ticket,
          ...(error && error.invalidReport ? { report: null, settled: null, retryingSources: false } : {}),
          error: describe(error),
          errorSource: 'status',
        });
        return null;
      }
    };

    /** One POST that runs the Host cycle and answers with its report. */
    const runCheck = async () => {
      if (store.loading) return store.report;
      if (store.report && store.report.running) {
        await readStatus();
        return store.report;
      }
      const ticket = beginReportRequest();
      commit({ loading: true });
      try {
        const body = await postJson(CHECK_URL);
        const report = requireStatusReport(body);
        const clear = store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        const accepted = commit({ request: ticket, report, ...clear });
        return accepted ? report : store.report;
      } catch (error) {
        commit({
          request: ticket,
          ...(error && error.invalidReport ? { report: null, settled: null } : {}),
          error: describe(error),
          errorSource: 'action',
        });
        return null;
      } finally {
        commit({ loading: false });
      }
    };

    /** Dismiss or restore one reported problem; the Host persists the choice. */
    const runAck = async (action, key) => {
      if (store.ackBusy) return;
      const ticket = beginReportRequest();
      commit({ ackBusy: key });
      try {
        const body = await postJson(ACK_URL, { action, key });
        const report = requireStatusReport(body);
        commit({ request: ticket, report, error: null, errorSource: null });
      } catch (error) {
        commit({
          request: ticket,
          ...(error && error.invalidReport ? { report: null, settled: null } : {}),
          error: describe(error),
          errorSource: 'ack',
        });
      } finally {
        commit({ ackBusy: null });
      }
    };

    /** Re-read the plugin sources only; the Host answers before it finishes. */
    const runSourceRetry = async () => {
      if (store.retryingSources) {
        return { ok: false, busy: true, status: 'busy', error: '正在重读插件源，请稍候。' };
      }
      const ticket = beginReportRequest();
      commit({ retryingSources: true });
      try {
        const body = await postJson(RETRY_SOURCES_URL);
        const report = requireStatusReport(body);
        const clear = store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        const accepted = commit({
          request: ticket,
          report,
          retryingSources: Boolean(report.retryingSources),
          ...clear,
        });
        if (!accepted) {
          // A newer reply already owns the report; keep the retry indicator in
          // line with that snapshot instead of forcing the optimistic value.
          commit({ retryingSources: Boolean(store.report && store.report.retryingSources) });
        }
        return { ok: true, status: 'retrying', report };
      } catch (error) {
        const message = describe(error);
        const accepted = commit({
          request: ticket,
          ...(error && error.invalidReport ? { report: null, settled: null } : {}),
          error: message,
          errorSource: 'action',
          retryingSources: false,
        });
        if (!accepted) {
          commit({ retryingSources: Boolean(store.report && store.report.retryingSources) });
        }
        return { ok: false, status: 'failed', error: message };
      }
    };

    /** Upgrade, repair, or install the dependencies of one plugin. */
    const runAction = async (name, action, extra = {}) => {
      const key = `${name}:${action}`;
      if (store.actionBusy) {
        return { ok: false, busy: true, status: 'busy', name, action, error: '已有操作正在进行，请稍候再试。' };
      }
      const ticket = beginReportRequest();
      commit({ actionBusy: key, lastAction: null });
      try {
        const body = await postJson(ACTION_URL, { name, action, ...extra });
        const report = validStatusReport(body.report) ? body.report : null;
        const outcome = normalizeActionResult(name, action, body.action);
        const clear = outcome.ok && store.errorSource === 'action' ? { error: null, errorSource: null } : {};
        commit({
          request: ticket,
          ...(report ? { report } : {}),
          lastAction: { ...outcome, at: Date.now() },
          ...(outcome.ok ? clear : { error: outcome.error, errorSource: 'action' }),
        });
        return outcome;
      } catch (error) {
        const message = describe(error);
        const outcome = actionFailure(name, action, 'request-failed', message);
        commit({ request: ticket, error: message, errorSource: 'action', lastAction: { ...outcome, at: Date.now() } });
        return outcome;
      } finally {
        commit({ actionBusy: null });
      }
    };

    /** Ask the desktop host to restart DSH once the current request has flushed. */
    const runRestart = async () => {
      if (store.restartBusy) {
        return { ok: false, busy: true, status: 'busy', error: '正在重启 DSH，请稍候。' };
      }
      if (store.actionBusy || store.loading || store.upgradeBusy || store.accountBusy || store.syncBusy) {
        return { ok: false, busy: true, status: 'busy', error: '正在处理其他任务，完成后再重启 DSH。' };
      }
      commit({ restartBusy: true, error: null, errorSource: null });
      try {
        const body = await postJson(RESTART_URL);
        if (body.restarting !== true) throw new Error('宿主未确认桌面重启请求。');
        return { ok: true, status: 'restarting', restarting: true };
      } catch (error) {
        const message = describe(error);
        commit({ restartBusy: false, error: message, errorSource: 'action' });
        return { ok: false, status: 'failed', error: message };
      }
    };

    const compactSettingsOps = (ops) => {
      const seen = new Set();
      const kept = [];
      for (let index = ops.length - 1; index >= 0; index -= 1) {
        const op = ops[index];
        const patch = {};
        for (const [key, value] of Object.entries(op.patch || {})) {
          if (seen.has(key)) continue;
          seen.add(key);
          patch[key] = value;
        }
        if (Object.keys(patch).length === 0 || op.status === 'success') continue;
        kept.unshift({ ...op, patch });
      }
      return kept;
    };

    const overlaySettings = (server, ops) => {
      const view = { ...(server && typeof server === 'object' ? server : {}) };
      for (let index = ops.length - 1; index >= 0; index -= 1) {
        Object.assign(view, ops[index].patch || {});
      }
      return view;
    };

    /** Save one settings patch; the Host re-arms its timer from it. */
    const updateSettings = async (patch) => {
      const id = ++settingsSeq;
      const op = { id, patch: { ...(patch || {}) }, status: 'pending' };
      settingsOps.push(op);
      settingsPending += 1;
      settingsEpoch += 1;
      commit({
        settings: { ...(store.settings ?? {}), ...op.patch },
        settingsSaving: true,
        settingsDirty: true,
        settingsError: null,
      });
      // Serialize writes so two quick toggles cannot land out of order and an
      // older response cannot visually undo the newer optimistic value.
      const task = settingsQueue.then(async () => {
        const ticket = beginReportRequest();
        try {
          const body = await postJson(SETTINGS_URL, op.patch);
          op.status = 'success';
          settingsPending -= 1;
          settingsEpoch += 1;
          const latest = settingsPending === 0;
          // Only the newest accepted reply may replace the report; a lagging
          // settings answer still updates settings, never an older report.
          const report = reportRequestCurrent(ticket) && validStatusReport(body.report) ? body.report : null;
          if (!latest) {
            if (report) commit({ request: ticket, report, reportSettingsEpoch: settingsEpoch });
            return;
          }
          settingsOps = compactSettingsOps(settingsOps);
          const dirty = settingsOps.length > 0;
          // The Host may answer with a partial settings object. Merge only the
          // fields it returned so concurrent/local values are not wiped out.
          const returned = body.settings ?? body.report?.settings;
          const server = {
            ...(store.settings ?? {}),
            ...(returned && typeof returned === 'object' && !Array.isArray(returned) ? returned : {}),
          };
          commit({
            ...(report ? { request: ticket, report, reportSettingsEpoch: settingsEpoch } : {}),
            settings: overlaySettings(server, settingsOps),
            settingsSaving: false,
            settingsDirty: dirty,
            settingsError: dirty ? (store.settingsError || '部分设置未保存，请重试。') : null,
          });
        } catch (error) {
          op.status = 'failed';
          settingsPending -= 1;
          settingsEpoch += 1;
          const latest = settingsPending === 0;
          if (!latest) return;
          let server = store.settings ?? {};
          let report = null;
          let reportTicket = null;
          try {
            const readTicket = beginReportRequest();
            const response = await fetchRead(STATUS_URL, { headers: { accept: 'application/json' } });
            const status = await readJson(response);
            if (response.ok && status?.ok && validStatusReport(status.report) && status.report.settings
              && reportRequestCurrent(readTicket)) {
              server = {
                ...(typeof server === 'object' && server ? server : {}),
                ...(typeof status.report.settings === 'object' && status.report.settings ? status.report.settings : {}),
              };
              report = status.report;
              reportTicket = readTicket;
            }
          } catch {
            /* keep the last known Host snapshot */
          }
          if (settingsPending !== 0) return;
          settingsOps = compactSettingsOps(settingsOps);
          const fresh = report && reportTicket && reportRequestCurrent(reportTicket);
          commit({
            ...(fresh ? { request: reportTicket, report, reportSettingsEpoch: reportTicket.settings } : {}),
            settings: overlaySettings(server, settingsOps),
            settingsSaving: false,
            settingsDirty: true,
            settingsError: describe(error),
          });
        }
      });
      settingsQueue = task.catch(() => {});
      return task;
    };

    /**
     * Build the setup document on the Host, then hand it to the browser as a
     * download; when that is unavailable the text goes to the clipboard and the
     * written path stays visible so the file can be found anyway.
     */
