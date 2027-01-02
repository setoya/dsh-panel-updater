import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareVersions, parseVersion } from '../lib/semver.js';
import { installScheduler } from '../lib/scheduler.js';
import { writeSettings } from '../lib/settings.js';
import { report } from '../lib/report.js';
import { STARTUP_DELAY_MS } from '../lib/constants.js';

let checks = 0;
const check = (condition, message) => {
  checks += 1;
  assert.ok(condition, message);
};

// Strict SemVer parsing and ordering.
for (const invalid of [
  '', 'v1.2.3', '1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03',
  '1.2.3-01', '1.2.3-alpha.01', '1.2.3-', '1.2.3+', '1.2.3-alpha..1',
]) {
  check(parseVersion(invalid) === null, `invalid semver accepted: ${JSON.stringify(invalid)}`);
}
for (const valid of ['0.0.0', '1.2.3', '1.2.3-alpha.1', '1.2.3+build.5', '1.2.3-rc.1+sha.abc']) {
  check(parseVersion(valid) !== null, `valid semver rejected: ${valid}`);
}
check(compareVersions('9007199254740993.0.0', '9007199254740992.0.0') === 1, 'large numeric core lost precision');
const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
for (let index = 1; index < ordered.length; index += 1) {
  check(compareVersions(ordered[index - 1], ordered[index]) === -1, `${ordered[index - 1]} should sort before ${ordered[index]}`);
  check(compareVersions(ordered[index], ordered[index - 1]) === 1, `${ordered[index]} should sort after ${ordered[index - 1]}`);
}
check(compareVersions('1.2.3+build.1', '1.2.3+build.9') === 0, 'build metadata must not affect precedence');
check(compareVersions('1.2.3', 'v1.2.3') === null, 'non-semver tag should not compare');

// Scheduler: startup timer lifecycle, settings changes, and cleanup.
const fakeTimers = [];
let fakeNow = 1_000_000;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const originalTitleDates = Date.now;
let nextTimerId = 1;
globalThis.setTimeout = (fn, delay) => {
  const timer = {
    id: nextTimerId++,
    fn,
    delay,
    at: fakeNow + delay,
    cleared: false,
    unref() { return this; },
  };
  fakeTimers.push(timer);
  return timer;
};
globalThis.clearTimeout = (timer) => {
  if (timer) timer.cleared = true;
};
Date.now = () => fakeNow;
const active = () => fakeTimers.filter((timer) => !timer.cleared);
const fire = async (timer) => {
  timer.cleared = true;
  timer.fn();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};
const temp = mkdtempSync(join(tmpdir(), 'dsh-updater-scheduler-'));
const previousProfile = process.env.DSH_PROFILE_DIR;
const previousHome = process.env.DSH_HOME;
process.env.DSH_PROFILE_DIR = temp;
process.env.DSH_HOME = temp;
let cleanup = null;
try {
  writeSettings({ autoCheck: true, checkOnStartup: true, autoUpdate: false, intervalMinutes: 12, ignored: [], ignoredVersions: [], ignoredChecks: [] });
  let checksStarted = [];
  const activation = {
    reschedule: null,
    silentSourceRetry: null,
    silentGithubRetry: null,
    checkInBackground(trigger) { checksStarted.push(trigger); return Promise.resolve(); },
  };
  const ctx = { effect(fn) { cleanup = fn(); } };
  installScheduler(ctx, { activation });
  check(active().length === 2, 'expected startup and interval timers');
  check(active().some((timer) => timer.delay === STARTUP_DELAY_MS), 'startup timer missing');
  check(report.runtime.schedule?.checkOnStartup === true, 'startup schedule not published');
  check(report.runtime.schedule?.nextStartupAt === fakeNow + STARTUP_DELAY_MS, 'startup timestamp not published');

  // Changing settings while the startup timer is pending must clear or re-arm it
  // and never leave a stale countdown in the report.
  fakeNow += 1_000;
  writeSettings({ checkOnStartup: false, intervalMinutes: 12 });
  activation.reschedule();
  check(!active().some((timer) => timer.delay === STARTUP_DELAY_MS), 'disabled startup timer still pending');
  check(report.runtime.schedule.checkOnStartup === false, 'disabled startup still published');
  check(report.runtime.schedule.nextStartupAt === null, 'disabled startup timestamp still published');
  writeSettings({ checkOnStartup: true });
  activation.reschedule();
  const pendingStartup = active().find((timer) => timer.delay === STARTUP_DELAY_MS);
  check(Boolean(pendingStartup), 're-enabled startup check was not scheduled');
  check(pendingStartup.at === fakeNow + STARTUP_DELAY_MS, 're-armed startup delayed from stale time');

  await fire(pendingStartup);
  check(checksStarted.length === 1 && checksStarted[0] === 'startup', 'startup cycle did not run');
  check(report.runtime.schedule.checkOnStartup === false, 'startup state not cleared after run');
  check(report.runtime.schedule.nextStartupAt === null, 'startup timestamp not cleared after run');
  check(
    active().some((timer) => timer.delay === 12 * 60_000),
    `interval not re-armed after startup check: ${JSON.stringify(active().map((timer) => timer.delay))}`,
  );

  // Startup is one-shot per installation: toggling it later does not schedule a
  // second startup cycle, while the regular interval remains functional.
  writeSettings({ checkOnStartup: false });
  activation.reschedule();
  writeSettings({ checkOnStartup: true });
  activation.reschedule();
  check(!active().some((timer) => timer.delay === STARTUP_DELAY_MS), 'startup scheduled twice in one session');

  cleanup();
  check(active().length === 0, 'cleanup left timers active');
  check(report.runtime.schedule === null, 'cleanup left schedule metadata');
} finally {
  if (cleanup) cleanup();
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  Date.now = originalTitleDates;
  if (previousProfile === undefined) delete process.env.DSH_PROFILE_DIR;
  else process.env.DSH_PROFILE_DIR = previousProfile;
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  rmSync(temp, { recursive: true, force: true });
}

console.log(`PASS semver-scheduler: ${checks} checks`);
