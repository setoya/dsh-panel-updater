import { STARTUP_DELAY_MS } from './constants.js';
import { readSettings } from './settings.js';
import { report } from './report.js';

export function installScheduler(ctx, env) {
  const A = env.activation;
  const checkInBackground = (trigger) => A.checkInBackground(trigger);
ctx.effect(() => {
  let timer = null;
  let first = null;
  let firstAt = null;
  let startupDone = false;
  let stopped = false;
  const publishSchedule = (patch) => {
    report.runtime.schedule = { ...(report.runtime.schedule ?? {}), ...patch };
  };
  const clearStartup = () => {
    if (first) clearTimeout(first);
    first = null;
    firstAt = null;
  };
  /** (Re)arm the repeating background check from the saved settings. */
  const arm = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (stopped) return;
    const settings = readSettings();
    report.settings = settings;
    const wantsStartup = settings.autoCheck && settings.checkOnStartup && !startupDone;
    if (!wantsStartup) {
      clearStartup();
    } else if (first === null) {
      firstAt = Date.now() + STARTUP_DELAY_MS;
      first = setTimeout(() => {
        first = null;
        firstAt = null;
        if (stopped) return;
        const current = readSettings();
        publishSchedule({ checkOnStartup: false, nextStartupAt: null });
        if (!current.autoCheck || !current.checkOnStartup) return;
        startupDone = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        publishSchedule({ lastTriggerAt: Date.now() });
        void checkInBackground('startup').finally(() => {
          if (!stopped) arm();
        });
      }, STARTUP_DELAY_MS);
      if (typeof first.unref === 'function') first.unref();
    }
    // Publish the actual pending one-shot state so the panel never shows a
    // stale countdown after settings are changed.
    if (first === null) {
      publishSchedule({ checkOnStartup: false, nextStartupAt: null });
    } else {
      publishSchedule({ checkOnStartup: true, nextStartupAt: firstAt });
    }
    if (!settings.autoCheck) {
      publishSchedule({ autoCheck: false, intervalMinutes: settings.intervalMinutes, nextCheckAt: null });
      return;
    }
    const delay = settings.intervalMinutes * 60_000;
    publishSchedule({
      autoCheck: true,
      intervalMinutes: settings.intervalMinutes,
      nextCheckAt: Date.now() + delay,
    });
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      publishSchedule({ nextCheckAt: null, lastTriggerAt: Date.now() });
      // Re-arm only after the cycle (including any installs) settles. A slow
      // check therefore cannot overlap the next one or silently push it out.
      void checkInBackground('interval').finally(() => {
        if (!stopped) arm();
      });
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
  };
  const initial = readSettings();
  report.settings = initial;
  arm();
  A.reschedule = arm;
  return () => {
    stopped = true;
    A.reschedule = null;
    clearStartup();
    if (timer) clearTimeout(timer);
    timer = null;
    if (A.silentSourceRetry) clearTimeout(A.silentSourceRetry);
    if (A.silentGithubRetry) clearTimeout(A.silentGithubRetry);
    A.silentSourceRetry = null;
    A.silentGithubRetry = null;
    report.runtime.schedule = null;
  };
}, 'updater schedule');
}
