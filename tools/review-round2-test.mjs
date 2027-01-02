// Second-round boundary regression coverage: 23 synthetic scenarios.
// manual / auto / batch x {applied, cancelled, unknown, timeout-text,
// timeout-code-returned, timeout-code-thrown, incomplete-before}, plus repair
// with per-entry switches and bundle-only switches. Every case runs against a
// fresh temporary profile and an in-memory fake manager; the real profile is
// never touched, and environment overrides are restored before exit.
//
// Exit codes: 0 all checks pass, 1 at least one CHECK remains, 2 harness error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const load = (name) => import(pathToFileURL(path.join(root, 'lib', `${name}.js`)).href);

const NAME = 'fixture-local-updater';
const OLD = '1.0.0';
const TARGET = '2.0.0';
const MODES = ['manual', 'auto', 'batch'];
const SCENARIOS = [
  'applied',
  'cancelled',
  'unknown',
  'timeout-text',
  'timeout-code-returned',
  'timeout-code-thrown',
  'incomplete-before',
];

// Every path the updater could consult is redirected below the temporary root.
const ENV_KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'DSH_HOME', 'TMP', 'TEMP', 'TMPDIR'];
const savedEnv = new Map([...ENV_KEYS, 'DSH_PROFILE_DIR'].map((key) => [key, process.env[key]]));
const savedFetch = globalThis.fetch;

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
}

let tmp;
try {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-updater-review-round2-'));
  await run(tmp);
  for (const item of checks) console.log(item.ok ? 'PASS' : 'CHECK', item.name, item.detail);
  const n = checks.filter((item) => item.ok).length;
  console.log(`TOTAL ${checks.length} PASS ${n} CHECK ${checks.length - n}`);
  if (n !== checks.length) process.exitCode = 1;
} catch (error) {
  const expected = ['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'];
  console.log('STOP', checks.length, expected.includes(error?.name) ? error.name : 'Error');
  process.exitCode = 2;
} finally {
  globalThis.fetch = savedFetch;
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (tmp && path.basename(tmp).startsWith('dsh-updater-review-round2-') && fs.existsSync(tmp)) {
    const resolved = path.resolve(tmp);
    let real = null;
    try {
      real = fs.realpathSync(tmp);
    } catch {
      real = null;
    }
    if (real === resolved) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function run(tmp) {
  if (read(path.join(root, 'package.json')).name !== 'dsh-panel-updater') throw new Error('wrong project');
  for (const key of ENV_KEYS) {
    process.env[key] = path.join(tmp, key);
    fs.mkdirSync(process.env[key], { recursive: true });
  }
  let serial = 0;
  const newProfile = () => {
    serial += 1;
    const profile = fs.mkdtempSync(path.join(tmp, `profile-${String(serial).padStart(2, '0')}-`));
    process.env.DSH_PROFILE_DIR = profile;
    return profile;
  };
  newProfile();
  globalThis.fetch = async () => {
    throw new Error('offline fixture');
  };

  const { runAction } = await load('run-action');
  const { runOnce } = await load('engine');
  const { runUpgradeAll } = await load('bulk');
  const { report, resetReport } = await load('report');
  const { writeSettings } = await load('settings');
  const { profileRoot } = await load('paths');
  const { manifestCache } = await load('manifests');
  const { installedPackageComplete } = await load('update-reconcile');
  const { readUpdateHistory } = await load('history');

  const applied = { application: 'applied' };
  const bundle = {
    name: NAME,
    version: OLD,
    source: '',
    update: 'registry',
    availability: 'profile',
    enabled: true,
    rows: [{ entryId: 'example' }],
  };
  const host = (extra = {}) => ({
    listBundles: async () => [bundle],
    listPlugins: async () => [],
    listIndexes: () => [],
    listVersions: async () => ({ status: 'listed', versions: [{ version: TARGET }] }),
    setPluginEnabled: async () => applied,
    setBundleEnabled: async () => applied,
    updateBundle: async () => applied,
    removeBundle: async () => ({ application: 'failed' }),
    installBundle: async () => ({ application: 'failed' }),
    ...extra,
  });
  const context = (manager) => ({
    ctx: { get: () => manager },
    activation: { drainPendingWork() {} },
  });
  const pkg = (profile) => path.join(profile, 'node_modules', NAME);
  const manifest = (profile) => path.join(pkg(profile), 'package.json');
  const entry = (profile) => path.join(pkg(profile), 'entry.js');
  function install(profile, version, hasEntry = true) {
    fs.mkdirSync(pkg(profile), { recursive: true });
    write(manifest(profile), { name: NAME, version, main: hasEntry ? 'entry.js' : 'not-installed.js' });
    if (hasEntry) fs.writeFileSync(entry(profile), version === OLD ? 'export default 1;' : 'export default 2;');
  }
  function setup() {
    const profile = newProfile();
    if (profileRoot() !== profile || !profile.startsWith(tmp + path.sep)) throw new Error('isolation');
    manifestCache.clear();
    resetReport('manual');
    Object.assign(report, {
      running: false,
      finishedAt: Date.now(),
      sync: null,
      upgradeAll: null,
      accountSync: null,
      lastRunFailed: false,
      installSeq: 0,
    });
    report.plugins = [{ name: NAME, from: OLD, to: TARGET, status: 'available', source: 'registry', spec: NAME }];
    report.counts.checked = 1;
    writeSettings({ autoCheck: true, autoUpdate: true });
    install(profile, OLD);
    return profile;
  }

  for (const mode of MODES) {
    for (const scenario of SCENARIOS) {
      const profile = setup();
      let updates = 0;
      let removals = 0;
      let completeAtSignal = false;
      // The independent installer below writes the complete new package while
      // the host call is still in flight, then reports its own integrity check.
      if (scenario === 'incomplete-before') install(profile, TARGET, false);
      let start;
      const anotherUpdater = new Promise((resolve) => {
        start = resolve;
      }).then(async () => {
        install(profile, TARGET);
        completeAtSignal = (await installedPackageComplete(profile, NAME, TARGET)).ok;
      });
      const manager = host({
        updateBundle: async () => {
          updates += 1;
          start();
          await anotherUpdater;
          if (scenario === 'cancelled') return { application: 'cancelled' };
          if (scenario === 'unknown') return null;
          if (scenario === 'timeout-text') throw new Error('host response timed out');
          if (scenario === 'timeout-code-returned') {
            return { application: 'failed', error: { code: 'ETIMEDOUT', message: 'deadline exceeded' } };
          }
          if (scenario === 'timeout-code-thrown') {
            throw Object.assign(new Error('deadline exceeded'), { code: 'ETIMEDOUT' });
          }
          return applied;
        },
        removeBundle: async () => {
          removals += 1;
          return { application: 'failed' };
        },
      });
      const env = context(manager);
      let result;
      if (mode === 'manual') result = await runAction(env, NAME, 'upgrade');
      else if (mode === 'auto') await runOnce(env.ctx, 'timer', { allowUpdate: true });
      else {
        await runUpgradeAll(env);
        result = report.upgradeAll?.items?.[0];
      }
      const row = report.plugins.find((item) => item.name === NAME);
      const disk = read(manifest(profile)).version;
      const valid = (await installedPackageComplete(profile, NAME, disk)).ok;
      const isNew = disk === TARGET && valid && fs.readFileSync(entry(profile), 'utf8') === 'export default 2;';
      const status = mode === 'manual' || mode === 'batch' ? result?.status : row?.status;
      const reported = ['current', 'updated'].includes(status) || result?.ok === true;
      const logged = readUpdateHistory().length > 0;
      const preserved = row?.note === 'update-failed-preserved';
      let ok;
      if (scenario === 'incomplete-before') ok = !reported || isNew;
      else if (scenario === 'applied') ok = updates === 1 && completeAtSignal && isNew && !removals && reported;
      else ok = updates === 1 && completeAtSignal && isNew && !removals && !reported && !logged && preserved;
      record(
        `${mode}-${scenario}`,
        ok,
        `writes=${updates} validAtSignal=${completeAtSignal} remove=${removals} disk=${
          isNew ? 'new' : disk === OLD ? 'old' : 'incomplete'
        } success=${reported} flagged=${preserved}`,
      );
    }
  }

  for (const perEntry of [true, false]) {
    setup();
    const manager = host({ listPlugins: async () => [{ entryId: 'example', enabled: true, fiberPhase: 'failed' }] });
    if (!perEntry) delete manager.setPluginEnabled;
    const result = await runAction(context(manager), NAME, 'repair');
    const failed = report.plugins[0].runtime?.failed;
    record(
      `repair-${perEntry ? 'entry' : 'bundle-only'}`,
      failed === 1 && result.ok === false,
      `failed=${Number(failed)} ok=${Boolean(result.ok)} remounted=${result.status === 'remounted'} warnings=${Boolean(
        result.warnings?.length,
      )}`,
    );
  }
}
