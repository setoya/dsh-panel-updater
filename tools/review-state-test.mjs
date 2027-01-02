// Focused regression coverage for the review-state fixes:
// strict settings booleans, auto-update re-checks during a scan, queue
// privilege intersection / rejection, ignore-list capacity, history warning
// visibility and route validation. Every scenario uses a fresh temporary
// DSH_HOME and DSH_PROFILE_DIR.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (name) => import(pathToFileURL(path.join(root, 'lib', `${name}.js`)).href);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-updater-review-state-'));
for (const key of ['DSH_HOME', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']) {
  process.env[key] = path.join(tmp, key);
  fs.mkdirSync(process.env[key], { recursive: true });
}
let serial = 0;
function fresh(label = 'fixture') {
  const dir = path.join(tmp, `${String(++serial).padStart(2, '0')}-${label}`);
  fs.mkdirSync(dir, { recursive: true });
  process.env.DSH_PROFILE_DIR = dir;
  return dir;
}
fresh('bootstrap');
globalThis.fetch = async () => {
  throw new Error('offline');
};

const {
  createActivation,
} = await load('activation');
const {
  readSettings,
  readSettingsDetailed,
  writeSettings,
} = await load('settings');
const {
  settingsFile,
  profileRoot,
  updateHistoryFile,
} = await load('paths');
const {
  report,
  resetReport,
} = await load('report');
const {
  runOnce,
} = await load('engine');
const {
  applyUpdateResult,
} = await load('results');
const {
  acknowledge,
  setVersionIgnored,
} = await load('ignore');
const {
  SETTINGS_PATH,
} = await load('constants');
const {
  installRoutes,
} = await load('routes');

const name = 'review-alpha';
const from = '1.0.0';
const to = '2.0.0';
const bundle = { name, version: from, update: 'registry', source: '', rows: [{ entryId: 'unit' }] };
const applied = { application: 'applied' };
const row = () => ({
  name,
  from,
  to,
  status: 'available',
  deps: { installable: ['fixture-dep'], missing: ['fixture-dep'] },
});
const pkg = (profile, version = from) => {
  const dest = path.join(profile, 'node_modules', ...name.split('/'));
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }));
  fs.writeFileSync(path.join(dest, 'index.js'), `export const version = ${JSON.stringify(version)};\n`);
};
const listed = (...versions) => ({ status: 'listed', versions: versions.map((version) => ({ version })) });
const manager = (extra = {}) => ({
  listBundles: async () => [bundle],
  listPlugins: async () => [],
  listVersions: async () => listed(to),
  updateBundle: async () => applied,
  installBundle: async () => applied,
  removeBundle: async () => applied,
  setBundleEnabled: async () => applied,
  setPluginEnabled: async () => applied,
  ...extra,
});
const reset = (label = 'state') => {
  const profile = fresh(label);
  resetReport('review-state');
  report.running = false;
  report.sync = null;
  report.upgradeAll = null;
  report.plugins = [row()];
  report.errors = [];
  return profile;
};

const failures = [];
async function test(label, run) {
  try {
    await run();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures.push({ label, error });
    console.error(`FAIL ${label}: ${error?.stack || error}`);
  }
}

await test('settings: string/false-ish booleans are rejected before normalization', async () => {
  fresh('settings');
  writeSettings({ autoUpdate: false, autoCheck: false, checkOnStartup: false });
  const before = fs.readFileSync(settingsFile(), 'utf8');
  for (const [key, value] of [
    ['autoUpdate', 'false'],
    ['autoCheck', 'false'],
    ['checkOnStartup', 'false'],
    ['autoUpdate', 0],
    ['autoUpdate', null],
    ['intervalMinutes', '30'],
    ['ignored', 'nope'],
  ]) {
    assert.throws(() => writeSettings({ [key]: value }), /设置保存失败/);
  }
  assert.equal(fs.readFileSync(settingsFile(), 'utf8'), before);
  const settings = readSettings();
  assert.equal(settings.autoUpdate, false);
  assert.equal(settings.autoCheck, false);
  assert.equal(settings.checkOnStartup, false);
  assert.equal(readSettingsDetailed().conservative, false);
});

await test('settings: corrupt primary stays conservative and refuses overwrite', async () => {
  fresh('settings-corrupt');
  fs.writeFileSync(settingsFile(), '{');
  const state = readSettingsDetailed();
  assert.equal(state.conservative, true);
  assert.equal(state.settings.autoUpdate, false);
  assert.equal(state.settings.autoCheck, false);
  assert.equal(state.settings.checkOnStartup, false);
  assert.throws(() => writeSettings({ autoUpdate: true }), /保守模式/);
});

await test('routes: mistyped settings return 400 and leave the file untouched', async () => {
  fresh('routes');
  writeSettings({ autoUpdate: true, autoCheck: true, checkOnStartup: true });
  const before = fs.readFileSync(settingsFile(), 'utf8');
  const routes = new Map();
  const host = {
    effect(run) {
      run();
    },
    webServer: {
      register({ path: routePath, handler }) {
        routes.set(routePath, handler);
        return () => {};
      },
    },
  };
  const gate = {
    get(service) {
      if (service === 'connection') return { admit: () => ({ peer: 'fixture' }) };
      return undefined;
    },
    inject(names, run) {
      if (names.includes('webServer')) {
        run(host);
      } else {
        run(gate);
      }
      return { dispose() {} };
    },
    effect(run) {
      run();
    },
  };
  installRoutes(gate, {
    activation: {},
    acknowledge: async () => ({ ok: true }),
    setVersionIgnored: async () => ({ ok: true }),
    setUnverifiedIgnored: async () => ({ ok: true }),
    reschedule() {},
  });
  const handler = routes.get(SETTINGS_PATH);
  assert.equal(typeof handler, 'function');
  const invoke = (body) =>
    new Promise((resolve) => {
      const request = Readable.from([Buffer.from(JSON.stringify(body))]);
      request.method = 'POST';
      request.url = SETTINGS_PATH;
      request.headers = { host: '127.0.0.1:55323', 'content-type': 'application/json' };
      const response = {
        status: null,
        text: '',
        writeHead(status) {
          this.status = status;
        },
        end(text) {
          this.text = text;
          resolve(this);
        },
      };
      handler(request, response).catch((error) => resolve({ status: 500, text: String(error) }));
    });
  const rejected = await invoke({ autoUpdate: 'false', autoCheck: 'false', checkOnStartup: 'false' });
  assert.equal(rejected.status, 400);
  const rejectedBody = JSON.parse(rejected.text);
  assert.equal(rejectedBody.ok, false);
  assert.match(rejectedBody.error, /布尔值/);
  assert.equal(fs.readFileSync(settingsFile(), 'utf8'), before);
  assert.equal(readSettings().autoUpdate, true);

  const accepted = await invoke({ autoUpdate: false });
  assert.equal(accepted.status, 200);
  assert.equal(readSettings().autoUpdate, false);
});

await test('engine: turning autoUpdate off during the version lookup blocks the install', async () => {
  const profile = reset('engine-off');
  pkg(profile, from);
  writeSettings({ autoUpdate: true });
  let lookups = 0;
  let calls = 0;
  const m = manager({
    listBundles: async () => [{ ...bundle, availability: 'profile' }],
    listIndexes: () => [],
    listVersions: async () => {
      lookups += 1;
      writeSettings({ autoUpdate: false });
      return listed(to);
    },
    updateBundle: async () => {
      calls += 1;
      pkg(profile, to);
      return applied;
    },
  });
  await runOnce({ get: () => m }, 'timer', { allowUpdate: true });
  assert.ok(lookups > 0);
  assert.equal(calls, 0);
  assert.equal(readSettings().autoUpdate, false);
  const current = report.plugins.find((item) => item.name === name);
  assert.equal(current.status, 'skipped');
  assert.equal(current.note, 'auto-update-off');
});

await test('engine: settings becoming corrupt during the lookup blocks the install', async () => {
  const profile = reset('engine-corrupt');
  pkg(profile, from);
  writeSettings({ autoUpdate: true });
  let calls = 0;
  const m = manager({
    listBundles: async () => [{ ...bundle, availability: 'profile' }],
    listIndexes: () => [],
    listVersions: async () => {
      fs.writeFileSync(settingsFile(), '{');
      return listed(to);
    },
    updateBundle: async () => {
      calls += 1;
      pkg(profile, to);
      return applied;
    },
  });
  await runOnce({ get: () => m }, 'timer', { allowUpdate: true });
  assert.equal(calls, 0);
  assert.equal(report.settings.autoUpdate, false);
  const current = report.plugins.find((item) => item.name === name);
  assert.equal(current.status, 'skipped');
  assert.equal(current.note, 'auto-update-off');
});

await test('engine: allowUpdate:false remains read-only even with autoUpdate enabled', async () => {
  const profile = reset('engine-readonly');
  pkg(profile, from);
  writeSettings({ autoUpdate: true });
  let calls = 0;
  const m = manager({
    listBundles: async () => [{ ...bundle, availability: 'profile' }],
    listIndexes: () => [],
    listVersions: async () => listed(to),
    updateBundle: async () => {
      calls += 1;
      pkg(profile, to);
      return applied;
    },
  });
  await runOnce({ get: () => m }, 'manual', { allowUpdate: false });
  assert.equal(calls, 0);
  const current = report.plugins.find((item) => item.name === name);
  assert.equal(current.status, 'skipped');
  assert.equal(current.note, 'deferred');
});

await test('activation: queued read-only request wins and failures reject', async () => {
  const activation = createActivation({});
  let actual;
  const pending = activation.queueCheckAfterBusy('manual', { allowUpdate: false });
  const other = activation.queueCheckAfterBusy('timer', { allowUpdate: true });
  activation.check = async (trigger, options) => {
    actual = options.allowUpdate;
    throw new Error('fixture rejection');
  };
  const settled = Promise.allSettled([pending, other]);
  activation.startQueuedCheck();
  const [first, second] = await settled;
  assert.equal(pending, other);
  assert.equal(first.status, 'rejected');
  assert.equal(second.status, 'rejected');
  assert.equal(actual, false);
});

await test('activation: no unhandled rejection when nobody awaits the shared queued promise', async () => {
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled += 1;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const activation = createActivation({});
    activation.queueCheckAfterBusy('timer', {});
    activation.check = async () => {
      throw new Error('nobody is await' + 'ing');
    };
    activation.startQueuedCheck();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

await test('activation: a resolved queued cycle resolves all waiters', async () => {
  const activation = createActivation({});
  const first = activation.queueCheckAfterBusy('timer', { autoUpdate: true });
  const second = activation.queueCheckAfterBusy('manual', { autoUpdate: false });
  let seen;
  activation.check = async (trigger, options) => {
    seen = options.autoUpdate;
    return 'checked';
  };
  activation.startQueuedCheck();
  assert.equal(await first, 'checked');
  assert.equal(await second, 'checked');
  assert.equal(seen, false);
});

await test('ignore: a full ignoredVersions list fails explicitly and leaves the row untouched', async () => {
  reset('ignore-versions');
  report.plugins = [row()];
  writeSettings({ ignoredVersions: Array.from({ length: 200 }, (_, i) => `other-${i}@2.0.0`) });
  const result = setVersionIgnored(name, to, true);
  assert.equal(result.ok, false);
  assert.match(result.error, /上限/);
  assert.equal(report.plugins[0].status, 'available');
  assert.equal(report.plugins[0].note, undefined);
  assert.equal(readSettings().ignoredVersions.length, 200);
  assert.equal(readSettings().ignoredVersions.some((entry) => entry.includes(name)), false);

  writeSettings({ ignoredVersions: Array.from({ length: 199 }, (_, i) => `other-${i}@2.0.0`) });
  const accepted = setVersionIgnored(name, to, true);
  assert.equal(accepted.ok, true);
  assert.equal(report.plugins[0].status, 'skipped');
  assert.equal(report.plugins[0].note, 'version-ignored');
  const saved = readSettings().ignoredVersions;
  assert.equal(saved.length, 200);
  assert.equal(saved.includes(`${name}@${to}`), true);
});

await test('ignore: acknowledge refuses new ignored rules beyond capacity without flagging rows', async () => {
  reset('ignore-ack');
  writeSettings({ ignored: Array.from({ length: 200 }, (_, i) => `old:key-${i}`) });
  report.errors = [{
    stage: 'update',
    target: name,
    key: 'update:review-alpha',
    ignored: false,
    severity: 'error',
    message: 'fixture',
  }];
  const result = acknowledge({ action: 'ignore', key: 'update:review-alpha' });
  assert.equal(result.ok, false);
  assert.match(result.error, /上限/);
  assert.equal(report.errors[0].ignored, false);
  assert.equal(readSettings().ignored.includes('update:review-alpha'), false);
});

await test('history: successful update with unwritable history surfaces a warning', async () => {
  const profile = reset('history-warning');
  report.plugins = [row()];
  pkg(profile, to);
  fs.mkdirSync(updateHistoryFile(), { recursive: true });
  const outcome = await applyUpdateResult(report.plugins[0], applied, name, { bundle });
  assert.equal(outcome, 'updated');
  const current = report.plugins[0];
  assert.equal(current.status, 'updated');
  assert.equal(current.rollback, null);
  assert.match(String(current.historyWarning), /历史/);
  const warning = report.errors.find((item) => item.stage === 'history');
  assert.ok(warning);
  assert.equal(warning.severity, 'warning');
  assert.equal(warning.message, current.historyWarning);
});

await test('history: a normal update still records its audit entry and rollback', async () => {
  const profile = reset('history-ok');
  report.plugins = [row()];
  pkg(profile, to);
  const outcome = await applyUpdateResult(report.plugins[0], applied, name, { bundle });
  assert.equal(outcome, 'updated');
  const current = report.plugins[0];
  assert.equal(current.historyWarning, undefined);
  const history = JSON.parse(fs.readFileSync(updateHistoryFile(), 'utf8'));
  assert.equal(history.length, 1);
  assert.equal(history[0].name, name);
  assert.equal(history[0].to, to);
  assert.ok(current.rollback);
  assert.equal(report.errors.some((item) => item.stage === 'history'), false);
});

fs.rmSync(tmp, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`\n${failures.length} review-state test(s) failed`);
  process.exitCode = 1;
} else {
  console.log('\nall review-state tests passed');
}
