import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATUS_PATH, CHECK_PATH, RETRY_SOURCES_PATH, SETTINGS_PATH, ACTION_PATH, EXPORT_PATH, IMPORT_PATH, SOURCES_PATH, OPEN_PATH, UPGRADE_ALL_PATH, UPGRADE_ALL_CANCEL_PATH, ACCOUNT_PATH, ACCOUNT_SAVE_PATH, ACCOUNT_PREVIEW_PATH, ACCOUNT_APPLY_PATH, ACK_PATH, RESTART_PATH, ROUTE_WAIT_MS } from './constants.js';
import { messageOf } from './util.js';
import { profileRoot } from './paths.js';
import { writeSettings, validateSettingsValue } from './settings.js';
import { report, snapshot, pushError } from './report.js';
import { authorize, writeJson, readBody, rejectInvalidBody, revealRoots, revealAllowed, revealPath } from './http.js';
import { packagesInUse } from './locks.js';

export function installRoutes(ctx, env) {
  const A = env.activation;
  const check = env.check;
  const retrySources = env.retrySources;
  const runAction = env.runAction;
  const manageSources = env.manageSources;
  const buildExportDocument = env.buildExportDocument;
  const runImport = env.runImport;
  const runUpgradeAll = env.runUpgradeAll;
  const restartDesktop = env.restartDesktop;
  const accountStatus = env.accountStatus;
  const saveAccountSnapshot = env.saveAccountSnapshot;
  const previewAccount = env.previewAccount;
  const applyAccount = env.applyAccount;
  const acknowledge = env.acknowledge;
  const setVersionIgnored = env.setVersionIgnored;
  const setUnverifiedIgnored = env.setUnverifiedIgnored;
  const reschedule = env.reschedule;
  let gateCtx;
  let authServiceKey = 'connection.authentication';
  try {
    if (ctx.get('connection:authentication')) authServiceKey = 'connection:authentication';
  } catch {
    /* Keep the legacy service name when probing is unavailable. */
  }
  const gateScope = ctx.inject(['connection', authServiceKey], (loginCtx) => {
    gateCtx = loginCtx;
    return () => {
      if (gateCtx === loginCtx) gateCtx = undefined;
    };
  });
  ctx.effect(() => () => {
    // The scoped fiber held the only declaration that made `admit` readable;
    // keeping it alive after the route source is pulled back would leave a
    // dependency on a host that may never provide it.
    void Promise.resolve(gateScope && gateScope.dispose ? gateScope.dispose() : undefined).catch(() => {});
    gateCtx = undefined;
  });

ctx.inject(['webServer'], (host) => {
  host.effect(() => {
    const removeStatus = host.webServer.register({
      kind: 'exact',
      path: STATUS_PATH,
      handler: (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'GET') {
          writeJson(response, 405, { ok: false, error: 'GET only' });
          return;
        }
        try {
          writeJson(response, 200, { ok: true, report: snapshot() });
        } catch (error) {
          // A throw here used to drop the socket (the panel showed a bare
          // "load failed"); answer with the actual reason instead.
          pushError('route', STATUS_PATH, error, null, { severity: 'error' });
          writeJson(response, 500, { ok: false, error: 'report unavailable', detail: messageOf(error) });
        }
      },
    });
    const removeCheck = host.webServer.register({
      kind: 'exact',
      path: CHECK_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        // A cycle can outlive one request: answer with the snapshot either way and
        // let the panel follow the rest by polling, instead of holding the socket.
        const pending = check('panel').catch(() => {});
        // If the cycle was queued behind a mutation, answer immediately; the
        // panel already has the mutation's live report and polls for the
        // queued refresh instead of holding this request for the whole batch.
        const queuedBehindMutation = A.actionInFlight || packagesInUse() || Boolean(report.upgradeAll && report.upgradeAll.running);
        if (!queuedBehindMutation) {
          await Promise.race([
            pending,
            new Promise((resolve) => setTimeout(resolve, ROUTE_WAIT_MS)),
          ]);
        }
        writeJson(response, 200, { ok: true, report: snapshot() });
      },
    });
    const removeRetrySources = host.webServer.register({
      kind: 'exact',
      path: RETRY_SOURCES_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        // Answer at once: an unreachable index costs tens of seconds of connect
        // timeouts, so the panel follows the outcome by polling instead. If a
        // check/install is busy, retrySources marks itself pending and the
        // operation drain runs it before any queued full cycle.
        void retrySources().catch(() => {});
        writeJson(response, 202, { ok: true, report: snapshot() });
      },
    });
    const removeSettings = host.webServer.register({
      kind: 'exact',
      path: SETTINGS_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        // Reject mistyped values with a client error instead of letting
        // normalization coerce them (for example "false" into true).
        const verdict = validateSettingsValue(body);
        if (!verdict.ok) {
          writeJson(response, 400, { ok: false, error: `设置保存失败：${verdict.error}`, report: snapshot() });
          return;
        }
        try {
          const saved = writeSettings(body);
          report.settings = saved;
          if (typeof reschedule === 'function') reschedule();
          writeJson(response, 200, { ok: true, settings: saved, report: snapshot() });
        } catch (error) {
          writeJson(response, 500, { ok: false, error: messageOf(error), report: snapshot() });
        }
      },
    });
    const removeAction = host.webServer.register({
      kind: 'exact',
      path: ACTION_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        const name = typeof body.name === 'string' ? body.name : '';
        const action = typeof body.action === 'string' ? body.action : '';
        if (!name || !action) {
          writeJson(response, 400, { ok: false, error: 'name and action are required' });
          return;
        }
        let outcome;
        try {
          if (action === 'ignore-version' || action === 'restore-version') {
            outcome = setVersionIgnored(name, body.version, action === 'ignore-version');
          } else if (action === 'ignore-unverified' || action === 'restore-unverified') {
            outcome = setUnverifiedIgnored(name, body.version, action === 'ignore-unverified');
          } else {
            outcome = await runAction(name, action, {
              version: body.version,
              id: body.id,
              force: body.force === true,
              enabled: body.enabled,
            });
          }
        } catch (error) {
          outcome = { ok: false, error: messageOf(error) };
        }
        report.lastAction = { name, action, at: Date.now(), ...outcome };
        writeJson(response, 200, { ok: true, action: report.lastAction, report: snapshot() });
      },
    });
    const removeSync = host.webServer.register({
      kind: 'exact',
      path: EXPORT_PATH,
      handler: (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'GET') {
          writeJson(response, 405, { ok: false, error: 'GET only' });
          return;
        }
        let document;
        try {
          document = buildExportDocument();
        } catch (error) {
          const incomplete = error && error.code === 'EXPORT_INCOMPLETE';
          writeJson(response, incomplete ? 409 : 500, {
            ok: false,
            error: messageOf(error),
            report: snapshot(),
          });
          return;
        }
        let path = null;
        try {
          path = join(profileRoot(), 'dsh-updater-export.json');
          writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
        } catch {
          path = null;
        }
        writeJson(response, 200, { ok: true, document, path });
      },
    });
    const removeImport = host.webServer.register({
      kind: 'exact',
      path: IMPORT_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (report.sync && report.sync.running) {
          writeJson(response, 409, { ok: false, error: '同步安装正在进行，请稍候再试', report: snapshot() });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        if (report.sync && report.sync.running) {
          writeJson(response, 409, { ok: false, error: '同步安装正在进行，请稍候再试', report: snapshot() });
          return;
        }
        if (
          A.inFlight ||
          A.actionInFlight ||
          packagesInUse() ||
          A.sourceReadInProgress ||
          (report.upgradeAll && report.upgradeAll.running) ||
          (report.accountSync && report.accountSync.running)
        ) {
          writeJson(response, 409, { ok: false, error: '另一个安装或检查任务正在进行，请稍候再试', report: snapshot() });
          return;
        }
        // Installing plugins can take minutes, so answer at once and let the
        // panel follow `sync.items` through the status route.
        void runImport(body && body.document);
        writeJson(response, 202, { ok: true, report: snapshot() });
      },
    });
    const removeSources = host.webServer.register({
      kind: 'exact',
      path: SOURCES_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        const outcome = await manageSources(body.action, body.url, body.urls);
        if (outcome.ok) {
          // Re-read the changed list in the background; answer immediately.
          void retrySources().catch(() => {});
        }
        writeJson(response, outcome.ok ? 202 : 400, {
          ...outcome,
          report: snapshot(),
        });
      },
    });
    const removeOpen = host.webServer.register({
      kind: 'exact',
      path: OPEN_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        if (!revealAllowed(body.path, await revealRoots(host.get('pluginManager')))) {
          writeJson(response, 403, {
            ok: false,
            error: 'path is outside the places this panel may open',
          });
          return;
        }
        writeJson(response, 200, revealPath(body.path));
      },
    });
    const removeUpgradeAll = host.webServer.register({
      kind: 'exact',
      path: UPGRADE_ALL_PATH,
      handler: (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (report.upgradeAll && report.upgradeAll.running) {
          writeJson(response, 409, { ok: false, error: '批量升级正在进行，请稍候再试', report: snapshot() });
          return;
        }
        if (
          A.inFlight ||
          A.actionInFlight ||
          packagesInUse() ||
          A.sourceReadInProgress ||
          (report.sync && report.sync.running) ||
          (report.accountSync && report.accountSync.running)
        ) {
          writeJson(response, 409, { ok: false, error: '正在检查插件或处理其他安装任务，请稍候再试', report: snapshot() });
          return;
        }
        void runUpgradeAll();
        writeJson(response, 202, { ok: true, report: snapshot() });
      },
    });
    const removeUpgradeAllCancel = host.webServer.register({
      kind: 'exact',
      path: UPGRADE_ALL_CANCEL_PATH,
      handler: (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        const batch = report.upgradeAll;
        if (!batch || !batch.running) {
          writeJson(response, 409, { ok: false, error: '当前没有正在进行的批量升级', report: snapshot() });
          return;
        }
        A.batchCancelRequested = true;
        batch.cancelRequested = true;
        // The current package operation is not interrupted. It finishes (or
        // recovers) and the loop stops before selecting the next plugin.
        writeJson(response, 202, { ok: true, cancelling: true, report: snapshot() });
      },
    });
    const removeAccount = host.webServer.register({
      kind: 'exact',
      path: ACCOUNT_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'GET') {
          writeJson(response, 405, { ok: false, error: 'GET only' });
          return;
        }
        writeJson(response, 200, await accountStatus());
      },
    });
    const removeAccountSave = host.webServer.register({
      kind: 'exact',
      path: ACCOUNT_SAVE_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        writeJson(response, 200, await saveAccountSnapshot());
      },
    });
    const removeAccountPreview = host.webServer.register({
      kind: 'exact',
      path: ACCOUNT_PREVIEW_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'GET') {
          writeJson(response, 405, { ok: false, error: 'GET only' });
          return;
        }
        let device = 'desktop';
        try {
          const query = String(request.url ?? '').split('?')[1] ?? '';
          if (new URLSearchParams(query).get('device') === 'mobile') device = 'mobile';
        } catch {
          device = 'desktop';
        }
        writeJson(response, 200, await previewAccount(device));
      },
    });
    const removeAccountApply = host.webServer.register({
      kind: 'exact',
      path: ACCOUNT_APPLY_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (report.accountSync && report.accountSync.running) {
          writeJson(response, 409, { ok: false, error: '账号同步正在进行，请稍候再试', report: snapshot() });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        if (report.accountSync && report.accountSync.running) {
          writeJson(response, 409, { ok: false, error: '账号同步正在进行，请稍候再试', report: snapshot() });
          return;
        }
        if (
          A.inFlight ||
          A.actionInFlight ||
          packagesInUse() ||
          A.sourceReadInProgress ||
          (report.upgradeAll && report.upgradeAll.running) ||
          (report.sync && report.sync.running)
        ) {
          writeJson(response, 409, { ok: false, error: '另一个安装或检查任务正在进行，请稍候再试', report: snapshot() });
          return;
        }
        void applyAccount(body.names, body.device === 'mobile' ? 'mobile' : 'desktop');
        writeJson(response, 202, { ok: true, report: snapshot() });
      },
    });
    const removeAck = host.webServer.register({
      kind: 'exact',
      path: ACK_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        const body = await readBody(request);
        if (rejectInvalidBody(response, body)) return;
        const outcome = acknowledge(body);
        writeJson(response, outcome.ok ? 200 : 400, { ...outcome, report: snapshot() });
      },
    });
    const removeRestart = host.webServer.register({
      kind: 'exact',
      path: RESTART_PATH,
      handler: async (request, response) => {
        if (!authorize(gateCtx ?? host, request, response)) return;
        if (request.method !== 'POST') {
          writeJson(response, 405, { ok: false, error: 'POST only' });
          return;
        }
        if (!report.runtime.restart || typeof restartDesktop !== 'function') {
          writeJson(response, 409, { ok: false, error: '当前不是可自动重启的桌面 DSH 宿主，请手动退出并重新打开 DSH', report: snapshot() });
          return;
        }
        if (
          A.restarting ||
          report.runtime.restarting ||
          A.inFlight ||
          A.actionInFlight ||
          packagesInUse() ||
          A.sourceReadInProgress ||
          (report.upgradeAll && report.upgradeAll.running) ||
          (report.sync && report.sync.running) ||
          (report.accountSync && report.accountSync.running)
        ) {
          writeJson(response, 409, { ok: false, error: '正在处理安装或检查任务，请完成后重试重启', report: snapshot() });
          return;
        }
        A.restarting = true;
        report.runtime = { ...report.runtime, restarting: true };
        let outcome;
        try {
          outcome = await restartDesktop();
        } catch (error) {
          outcome = { ok: false, error: messageOf(error) };
        }
        if (!outcome || outcome.ok !== true) {
          A.restarting = false;
          report.runtime = { ...report.runtime, restarting: false };
          writeJson(response, 500, { ok: false, error: outcome?.error || '桌面重启启动失败，请手动退出并重新打开 DSH', report: snapshot() });
          return;
        }
        writeJson(response, 202, { ok: true, restarting: true, report: snapshot() });
      },
    });
    return () => {
      removeStatus();
      removeCheck();
      removeRetrySources();
      removeSettings();
      removeAction();
      removeSync();
      removeImport();
      removeSources();
      removeOpen();
      removeUpgradeAll();
      removeUpgradeAllCancel();
      removeAccount();
      removeAccountSave();
      removeAccountPreview();
      removeAccountApply();
      removeAck();
      removeRestart();
    };
  }, 'updater routes');
});
}
