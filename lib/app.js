import { BUILD, VERSION } from './constants.js';
import { readSettings } from './settings.js';
import { report } from './report.js';
import { acknowledge, setVersionIgnored, setUnverifiedIgnored } from './ignore.js';
import { manageSources } from './source-config.js';
import { buildExportDocument, runImport } from './transfer.js';
import { runUpgradeAll } from './bulk.js';
import { accountStatus, saveAccountSnapshot, previewAccount, applyAccount } from './account.js';
import { runAction } from './run-action.js';
import { createActivation } from './activation.js';
import { installRoutes } from './routes.js';
import { installScheduler } from './scheduler.js';
import { desktopRestartPlan, launchDesktopRestart } from './restart.js';

/**
 * Composition root: one activation wires the per-apply state, routes and
 * scheduler. Domain modules stay free of activation state and are passed an
 * env object explicitly.
 */
export function apply(ctx) {
  // A hot plugin reload may reuse the process-wide report while evaluating a
  // newer module. Refresh provenance on every activation so a hot-updated
  // backend never advertises the previous package/build.
  const restartPlan = desktopRestartPlan();
  report.runtime = {
    ...report.runtime,
    build: BUILD,
    version: VERSION,
    restart: Boolean(restartPlan),
    restarting: false,
  };
  const activation = createActivation(ctx);
  report.settings = readSettings();
  const env = {
    ctx,
    activation,
    check: activation.check,
    retrySources: activation.retrySources,
    runAction: (name, action, options = {}) => runAction(env, name, action, options),
    manageSources: (action, url, urls) => manageSources(ctx, action, url, urls),
    buildExportDocument: () => buildExportDocument(),
    runImport: (document) => runImport(env, document),
    runUpgradeAll: () => runUpgradeAll(env),
    restartDesktop: () => launchDesktopRestart(restartPlan),
    accountStatus: () => accountStatus(ctx),
    saveAccountSnapshot: () => saveAccountSnapshot(ctx),
    previewAccount: (device) => previewAccount(ctx, device),
    applyAccount: (names, device) => applyAccount(env, names, device),
    acknowledge,
    setVersionIgnored,
    setUnverifiedIgnored,
    reschedule: () => {
      if (typeof activation.reschedule === 'function') activation.reschedule();
    },
  };
  installRoutes(ctx, env);
  installScheduler(ctx, { activation });
}
