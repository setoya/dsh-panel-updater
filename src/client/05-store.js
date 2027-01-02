    // ---------------------------------------------------------------- store --
    const store = {
      report: null,
      settled: null,
      error: null,
      errorSource: null,
      loading: false,
      retryingSources: false,
      settings: null,
      settingsSaving: false,
      /** A save was attempted but the Host has not confirmed it. */
      settingsDirty: false,
      settingsError: null,
      actionBusy: null,
      lastAction: null,
      syncBusy: false,
      sourceBusy: false,
      sourceError: null,
      openError: null,
      openErrorPath: null,
      upgradeBusy: false,
      upgradeCancelBusy: false,
      restartBusy: false,
      /** Last Host install sequence observed by this page. */
      installSeqSeen: null,
      /** A package was really installed; reload once no transaction is running. */
      refreshPending: false,
      account: null,
      accountError: null,
      accountBusy: false,
      preview: null,
      previewDismissed: false,
      savedInfo: null,
      syncCode: null,
      codeCopied: false,
      showImport: false,
      /** Whether applying a sync code also applies the portable settings it carries. */
      applyImportedSettings: true,
      /** Rows per page in the plugin list; the card head offers 10/20/30. */
      pageSize: DEFAULT_PAGE_SIZE,
      page: 1,
      sortMode: 'default',
      /** Active status-filter chip (see CHIPS in UpdaterPage); 'all' shows everything. */
      filter: 'all',
      /** Plugin names ticked for the bulk action. */
      selected: [],
      /** Selection of the account/sync-code picker (separate from bulk uninstall). */
      previewSelected: [],
      /** Bulk selection mode: row checkboxes only render while this is on. */
      pickMode: false,
      codeInput: '',
      codeBusy: false,
      codeDoc: null,
      ackBusy: null,
      localeRevision: 0,
      listeners: new Set(),
    };

    /** Monotonic local sequence for GET /status; stale replies must never win. */
    let latestStatusRead = 0;
    /** Latest GET /account; an older reply must not overwrite a newer snapshot. */
    let latestAccountRead = 0;
    /** Bumped whenever a report is committed; in-flight status GETs go stale. */
    let reportEpoch = 0;
    /** Ordered settings writes; older responses can never replace a newer draft. */
    let settingsSeq = 0;
    let settingsPending = 0;
    let settingsOps = [];
    let settingsQueue = Promise.resolve();
    /** Bumped around every settings write so an older report cannot restore old values. */
    let settingsEpoch = 0;
    /**
     * Every request that can answer with a report or a settings snapshot takes
     * a ticket up front. Once a later reply (or a direct store write) has been
     * accepted, earlier tickets are stale and their answers must be dropped.
     */
    let reportRequestSeq = 0;
    let acceptedReportSeq = 0;
    /** Settings epoch the stored report's settings snapshot belongs to. */
    let reportSettingsEpoch = -1;

    const beginReportRequest = () => {
      reportRequestSeq += 1;
      return { seq: reportRequestSeq, settings: settingsEpoch };
    };

    const reportRequestCurrent = (ticket) => Boolean(ticket) && ticket.seq > acceptedReportSeq;

    /** True while the Host is executing an import or an account sync. */
    const applyRunning = (report) =>
      Boolean(report && ((report.sync && report.sync.running) || (report.accountSync && report.accountSync.running)));

    const emit = () => {
      for (const listener of Array.from(store.listeners)) {
        try {
          listener();
        } catch {
          /* one consumer must not break the others */
        }
      }
    };

    const commit = (patch) => {
      const { request, settingsRequestEpoch, reportSettingsEpoch: snapshotEpoch, ...rest } = patch;
      // A superseded request must not touch any shared state: not the report,
      // not settings, not the error banner.
      if (request && !reportRequestCurrent(request)) return false;
      if (request) acceptedReportSeq = request.seq;
      const hasReport = Object.prototype.hasOwnProperty.call(rest, 'report');
      const hasSettings = Object.prototype.hasOwnProperty.call(rest, 'settings');
      if (hasReport) {
        reportEpoch += 1;
        // A local report write is authoritative and invalidates every request
        // that was already in flight when it happened.
        if (!request) acceptedReportSeq = reportRequestSeq;
        reportSettingsEpoch = snapshotEpoch !== undefined
          ? snapshotEpoch
          : (request ? request.settings : settingsEpoch);
      } else if (hasSettings && snapshotEpoch === undefined) {
        // A direct settings write changes the live settings view; the report's
        // own snapshot (older, from the Host) must not be replayed later.
        reportSettingsEpoch = -1;
      }
      Object.assign(store, rest);
      const report = store.report;
      if (report && typeof report.installSeq === 'number' && Number.isFinite(report.installSeq)) {
        const seq = report.installSeq;
        if (store.installSeqSeen === null) store.installSeqSeen = seq;
        else if (seq > store.installSeqSeen) {
          store.installSeqSeen = seq;
          store.refreshPending = true;
        }
      }
      if (report && !report.running && ((report.plugins ?? []).length || (report.errors ?? []).length)) {
        store.settled = report;
      }
      // A status poll or an unrelated action may carry an older settings
      // snapshot. Never let it erase an optimistic edit or a failed save.
      const settingsFresh = reportSettingsEpoch === settingsEpoch;
      if (report && report.settings && !hasSettings && settingsFresh
        && settingsPending === 0 && !store.settingsSaving && !store.settingsDirty) {
        store.settings = report.settings;
      } else if (report && report.settings
        && store.settings && typeof store.settings === 'object' && !Array.isArray(store.settings)
        && (!settingsFresh || hasSettings)) {
        // Keep the stored report's snapshot aligned with the live settings view
        // so no later commit can bring a pre-edit value back.
        store.report = { ...report, settings: store.settings };
        reportSettingsEpoch = settingsEpoch;
      }
      emit();
      return true;
    };

    /**
     * Turn one failure into something the panel can show. A rejected session is
     * the one error a user can act on, and the Host's own wording ("unauthenticated
     * session") is English and technical, so it is mapped here.
     */
