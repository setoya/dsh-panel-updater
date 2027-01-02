#!/usr/bin/env node
/**
 * Independent P0 regression harness for dsh-panel-updater (audit-p0).
 *
 * This file is additive: it imports the production modules read-only and
 * exercises them with fake Host managers plus a throwaway profile directory
 * under os.tmpdir(). It never writes to the real profile, the repo's tests,
 * or the network (globalThis.fetch is replaced for the release-path tests).
 *
 * Run:
 *   node tools/audit-p0-regression.mjs
 *
 * Exit code: 0 only when every check passes. While fix agents are still
 * editing lib/, a failing check is a truthful record of current behavior and
 * must not be weakened.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { upgradeAction } from '../lib/actions-upgrade.js';
import { applyUpdateResult, normalizeHostResult } from '../lib/results.js';
import { report, resetReport } from '../lib/report.js';
import { readUpdateHistory } from '../lib/history.js';
import { readSources, sourceCache } from '../lib/market.js';
import { pickRegistryVersion } from '../lib/versions.js';
import { restorePoint } from '../lib/restore.js';
import { restorePointAction } from '../lib/actions-rollback.js';
import { createCheckpoint, setCheckpointStatus, installedVersionOnDisk } from '../lib/checkpoints.js';
import { readSelfUpdateState } from '../lib/self-update.js';
import { blockedVersions } from '../lib/manifests.js';
import { githubReleaseCache } from '../lib/release.js';
import { SELF_NAME } from '../lib/constants.js';

const ENV_KEYS = ['DSH_PROFILE_DIR', 'DSH_HOME', 'DSH_PROFILE'];

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  for (const key of ENV_KEYS) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
}

function preview(value) {
  if (value === undefined) return 'undefined';
  let text;
  if (value instanceof Error) text = `${value.name}: ${value.message}`;
  else if (typeof value === 'string') text = value;
  else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  if (text === undefined) text = String(value);
  return text.length > 800 ? `${text.slice(0, 800)}…` : text;
}

function makeCtx(root) {
  const profile = join(root, 'profile');
  const home = join(root, 'home');
  mkdirSync(profile, { recursive: true });
  mkdirSync(home, { recursive: true });
  // Isolate every path this suite can touch (profileRoot reads env dynamically).
  process.env.DSH_PROFILE_DIR = profile;
  process.env.DSH_HOME = home;
  delete process.env.DSH_PROFILE;

  const checks = [];
  return {
    root,
    profile,
    checks,
    check(label, pass, actual) {
      const ok = Boolean(pass);
      checks.push({ label, pass: ok, actual: ok ? undefined : preview(actual) });
      return ok;
    },
    writeInstalled(name, version) {
      const dir = join(profile, 'node_modules', ...name.split('/'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'package.json'),
        `${JSON.stringify({ name, version, main: 'index.js' }, null, 2)}\n`,
        'utf8',
      );
      writeFileSync(join(dir, 'index.js'), `module.exports = ${JSON.stringify(version)};\n`, 'utf8');
    },
    history() {
      try {
        return readUpdateHistory();
      } catch (error) {
        return [{ __historyReadError: preview(error) }];
      }
    },
  };
}

function resetModuleState() {
  resetReport('audit-p0-regression');
  report.running = false;
  report.installSeq = 0;
  report.plugins = [];
  report.sources = [];
  report.errors = [];
  report.upgradeAll = null;
  report.sync = null;
  report.accountSync = null;
  report.selfUpdate = null;
  report.counts = { checked: 0, updated: 0, current: 0, skipped: 0, failed: 0, warned: 0 };
  blockedVersions.clear();
  sourceCache.clear();
  githubReleaseCache.clear();
}

function trackedRow(name, version, source) {
  return { name, source, version, status: 'current', from: version, to: version };
}

function envStub() {
  return { activation: { drainPendingWork() {} } };
}

function acFor(bundle, manager) {
  return {
    manager,
    bundle,
    actionCapabilities: {},
    requireApi: () => undefined,
    selfUpdateable: true,
  };
}

function makeManager(ctx, options = {}) {
  const { versions = [], update = null, install = null, remove = null } = options;
  const calls = { listVersions: [], updateBundle: [], installBundle: [], removeBundle: [] };
  return {
    calls,
    async listVersions(name) {
      calls.listVersions.push(name);
      return { status: 'listed', versions: versions.map((version) => ({ version, bundle: true })) };
    },
    async updateBundle(name, version) {
      calls.updateBundle.push([name, version]);
      if (update) return update({ name, version, ctx });
      ctx.writeInstalled(name, version);
      return { result: { application: 'applied' } };
    },
    async installBundle(spec) {
      calls.installBundle.push(spec);
      if (install) return install({ spec, ctx });
      return { application: 'applied' };
    },
    async removeBundle(name) {
      calls.removeBundle.push(name);
      if (remove) return remove({ name, ctx });
      return { application: 'applied' };
    },
  };
}

async function callUpgrade(ctx, name, bundle, manager, tracked) {
  report.plugins = tracked ? [tracked] : [];
  let result = null;
  let error = null;
  try {
    result = await upgradeAction(envStub(), name, {}, acFor(bundle, manager));
  } catch (caught) {
    error = caught;
  }
  return { result, error };
}

/** Offline replacement for the GitHub API + asset download used by release updates. */
function releaseFetch(owner, repo, tag) {
  const assetName = `fixture-${tag}.tgz`;
  const assetUrl = `https://github.com/${owner}/${repo}/releases/download/${tag}/${assetName}`;
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
  const calls = [];
  return {
    calls,
    impl: async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === apiUrl) {
        return new Response(
          JSON.stringify({
            tag_name: tag,
            assets: [{ name: assetName, size: 8, browser_download_url: assetUrl }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === assetUrl) {
        return new Response(Buffer.from('fake-tgz'), {
          status: 200,
          headers: { 'content-type': 'application/octet-stream', 'content-length': '8' },
        });
      }
      throw new Error(`unexpected fetch in offline test: ${url}`);
    },
  };
}

async function setupCheckpoint(ctx, { name = 'alpha', from = '1.0.0', to = '2.0.0' } = {}) {
  ctx.writeInstalled(name, from);
  const bundle = { name, version: from, source: `npm:${name}@${from}`, update: 'registry' };
  const checkpoint = await createCheckpoint({
    profileDir: ctx.profile,
    name,
    expectedFrom: from,
    to,
    action: 'update',
    kind: 'registry',
    sourceSpec: bundle.source,
    protectIds: [],
  });
  return { bundle, checkpoint };
}

const tests = [];
function test(id, name, fn) {
  tests.push({ id, name, fn });
}

/* ------------------------------------------------------------------ *
 * 1) actions-upgrade: const bundle branches + no bogus success record
 * ------------------------------------------------------------------ */

test(
  'const/npm-newer-on-disk',
  'actions-upgrade: npm newerOnDisk 分支（旧 :154）不再 TypeError 且成功记录正确',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.0.0', 'npm:alpha@1.0.0');
    const manager = makeManager(ctx, { versions: ['2.0.0'] });
    const bundle = { name: 'alpha', version: '1.0.0', source: 'npm:alpha@1.0.0', update: 'registry' };

    const { result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked);

    ctx.check(
      '无 const 重赋值 TypeError（不抛出，result.error 也不含该文本）',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('升级成功（ok:true, status:updated）', result?.ok === true && result?.status === 'updated', result);
    ctx.check('manager.updateBundle 调用一次', manager.calls.updateBundle.length === 1, manager.calls.updateBundle);
    ctx.check('row 标记 updated', tracked.status === 'updated', { status: tracked.status, note: tracked.note });
    const history = ctx.history();
    ctx.check(
      '历史 1 条：from=1.5.0（真实磁盘基线） to=2.0.0',
      history.length === 1 && history[0].from === '1.5.0' && history[0].to === '2.0.0',
      history,
    );
  },
);

test(
  'const/npm-checkpoint-baseline',
  'actions-upgrade: npm prepared.version 分支（旧 :210）不再 TypeError 且历史 from 用磁盘基线',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.2.0');
    const tracked = trackedRow('alpha', '3.0.0', 'npm:alpha@3.0.0');
    const manager = makeManager(ctx, { versions: ['4.0.0'] });
    const bundle = { name: 'alpha', version: '3.0.0', source: 'npm:alpha@3.0.0', update: 'registry' };

    const { result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked);

    ctx.check(
      '无 const 重赋值 TypeError',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('升级成功（ok:true, status:updated）', result?.ok === true && result?.status === 'updated', result);
    ctx.check('manager.updateBundle 调用一次', manager.calls.updateBundle.length === 1, manager.calls.updateBundle);
    ctx.check('row 标记 updated', tracked.status === 'updated', { status: tracked.status, note: tracked.note });
    const history = ctx.history();
    ctx.check(
      '历史 1 条：from=1.2.0（恢复点基线） to=4.0.0',
      history.length === 1 && history[0].from === '1.2.0' && history[0].to === '4.0.0',
      history,
    );
  },
);

test(
  'const/release-baseline',
  'actions-upgrade: GitHub release 分支（旧 :49）不再 TypeError 且成功记录正确',
  async (ctx) => {
    const owner = 'example';
    const repo = 'repo-const';
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.0.0', `github:${owner}/${repo}`);
    const manager = makeManager(ctx, {
      install: ({ ctx: c }) => {
        c.writeInstalled('alpha', '2.0.0');
        return { application: 'applied' };
      },
    });
    const bundle = { name: 'alpha', version: '1.0.0', source: `github:${owner}/${repo}`, update: 'git' };
    const { impl } = releaseFetch(owner, repo, 'v2.0.0');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = impl;

    let result = null;
    let error = null;
    try {
      ({ result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked));
    } finally {
      globalThis.fetch = originalFetch;
      githubReleaseCache.clear();
    }

    ctx.check(
      '无 const 重赋值 TypeError',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('升级成功（ok:true, status:updated）', result?.ok === true && result?.status === 'updated', result);
    ctx.check(
      'manager.installBundle 以 file: 规格调用一次',
      manager.calls.installBundle.length === 1 && String(manager.calls.installBundle[0]).startsWith('file:'),
      manager.calls.installBundle,
    );
    ctx.check('row 标记 updated', tracked.status === 'updated', { status: tracked.status, note: tracked.note });
    const history = ctx.history();
    ctx.check(
      '历史 1 条：from=1.5.0 to=2.0.0',
      history.length === 1 && history[0].from === '1.5.0' && history[0].to === '2.0.0',
      history,
    );
  },
);

test(
  'const/npm-failure-no-success-record',
  'actions-upgrade: npm 分支失败（含旧 const 分支）不留错误成功记录',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.0.0', 'npm:alpha@1.0.0');
    const manager = makeManager(ctx, {
      versions: ['2.0.0'],
      update: () => ({ result: { application: 'failed', error: { code: 'operation-error', diagnostic: 'boom' } } }),
    });
    const bundle = { name: 'alpha', version: '1.0.0', source: 'npm:alpha@1.0.0', update: 'registry' };

    const { result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked);

    ctx.check(
      '无 const 重赋值 TypeError',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('失败结果 ok:false', result?.ok === false, result);
    ctx.check('manager.updateBundle 调用一次', manager.calls.updateBundle.length === 1, manager.calls.updateBundle);
    ctx.check('row 状态 failed', tracked.status === 'failed', { status: tracked.status, note: tracked.note });
    ctx.check('row.from 未被错误推进为失败目标 2.0.0', tracked.from !== '2.0.0', {
      from: tracked.from,
      to: tracked.to,
    });
    ctx.check('失败不写历史', ctx.history().length === 0, ctx.history());
    ctx.check('失败不推进 installSeq', report.installSeq === 0, report.installSeq);
  },
);

test(
  'const/release-failure-no-success-record',
  'actions-upgrade: release 分支失败（含旧 const 分支）不留错误成功记录',
  async (ctx) => {
    const owner = 'example';
    const repo = 'repo-fail';
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.0.0', `github:${owner}/${repo}`);
    const manager = makeManager(ctx, {
      install: ({ spec, ctx: c }) => {
        if (String(spec).startsWith('file:')) {
          return { application: 'failed', error: { code: 'operation-error', diagnostic: 'boom' } };
        }
        c.writeInstalled('alpha', '1.5.0');
        return { application: 'applied' };
      },
    });
    const bundle = { name: 'alpha', version: '1.0.0', source: `github:${owner}/${repo}`, update: 'git' };
    const { impl } = releaseFetch(owner, repo, 'v2.0.0');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = impl;

    let result = null;
    let error = null;
    try {
      ({ result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked));
    } finally {
      globalThis.fetch = originalFetch;
      githubReleaseCache.clear();
    }

    ctx.check(
      '无 const 重赋值 TypeError',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('失败结果 ok:false', result?.ok === false, result);
    ctx.check(
      'installBundle 至少一次 file: 安装尝试',
      manager.calls.installBundle.some((spec) => String(spec).startsWith('file:')),
      manager.calls.installBundle,
    );
    ctx.check('row 状态 failed', tracked.status === 'failed', { status: tracked.status, note: tracked.note });
    ctx.check('失败不写历史', ctx.history().length === 0, ctx.history());
    ctx.check('失败不推进 installSeq', report.installSeq === 0, report.installSeq);
  },
);

/* ------------------------------------------------------------------ *
 * 2) Host result parsing: malformed results must never look like success
 * ------------------------------------------------------------------ */

test(
  'results/malformed-verdicts',
  'applyUpdateResult: null/undefined/字符串/空对象/未知 application 一律不得判成功',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.0.0');
    const cases = [
      ['undefined', undefined],
      ['null', null],
      ['string "ok"', 'ok'],
      ['empty string', ''],
      ['empty object', {}],
      ['empty array', []],
      ['number 42', 42],
      ['boolean true', true],
      ['{result: undefined}', { result: undefined }],
      ['{result: null}', { result: null }],
      ['{result: "installed"}', { result: 'installed' }],
      ['unknown application', { application: 'weird' }],
      ['{result: {application: "weird"}}', { result: { application: 'weird' } }],
      ['{application: null}', { application: null }],
    ];
    const bad = [];
    for (const [label, raw] of cases) {
      const row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
      report.plugins = [row];
      let verdict;
      try {
        verdict = await applyUpdateResult(row, raw, 'alpha');
      } catch (error) {
        verdict = `threw:${error.message}`;
      }
      const history = ctx.history();
      if (!(verdict === 'failed' && row.status === 'failed' && row.from === '1.0.0' && history.length === 0)) {
        bad.push({
          label,
          verdict,
          status: row.status,
          from: row.from,
          to: row.to,
          note: row.note,
          history: history.length,
        });
      }
    }
    ctx.check(`全部 ${cases.length} 个畸形结果 ⇒ failed，不改 from、不写历史`, bad.length === 0, bad);
  },
);

test(
  'results/normalize-verdicts',
  'normalizeHostResult: 仅显式 Host 枚举/错误码算数，free-text 不算',
  async (ctx) => {
    const v1 = normalizeHostResult({
      application: 'failed',
      error: { code: 'invalid-spec', message: '2.0.0 is not a version newer than 1.0.0' },
    });
    ctx.check('invalid-spec + "not a version newer" ⇒ failed，not incompatible', v1.known && v1.failed && !v1.incompatible, v1);

    const v2 = normalizeHostResult({ application: 'failed', error: { message: 'x incompatible y' } });
    ctx.check('free-text "incompatible" ⇒ 不算 incompatible 且仍 failed', v2.failed && !v2.incompatible, v2);

    const v3 = normalizeHostResult({ application: 'failed', error: { code: 'incompatible-version' } });
    ctx.check('error.code==="incompatible-version" ⇒ incompatible', v3.incompatible, v3);

    const v4 = normalizeHostResult(undefined);
    ctx.check('undefined ⇒ known=false, failed=true', v4.known === false && v4.failed === true, v4);

    const v5 = normalizeHostResult({ result: { application: 'applied' } });
    ctx.check('wrapped applied ⇒ known=true, failed=false', v5.known === true && v5.failed === false, v5);
  },
);

test(
  'results/disk-confirmation',
  'applyUpdateResult: 成功必须读磁盘确认（旧/新/相等）',
  async (ctx) => {
    // (a) Host claims applied, disk still old.
    ctx.writeInstalled('alpha', '1.0.0');
    let row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    let result = await applyUpdateResult(row, { application: 'applied' }, 'alpha');
    ctx.check('applied 但磁盘仍 1.0.0 ⇒ failed', result === 'failed' && row.status === 'failed', {
      result,
      status: row.status,
      note: row.note,
    });
    ctx.check('未确认成功不写历史', ctx.history().length === 0, ctx.history());

    // (b) Disk moved ahead of our target while we ran.
    ctx.writeInstalled('alpha', '3.0.0');
    row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    result = await applyUpdateResult(row, { application: 'applied' }, 'alpha');
    ctx.check(
      'applied 且磁盘 3.0.0（领先目标）⇒ current（外部结算）',
      result === 'current' && row.status === 'current' && row.from === '3.0.0' && row.to === '3.0.0',
      { result, status: row.status, from: row.from, to: row.to, note: row.note },
    );
    ctx.check('外部结算不写更新历史', ctx.history().length === 0, ctx.history());

    // (c) Disk equals the target.
    ctx.writeInstalled('alpha', '2.0.0');
    row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    result = await applyUpdateResult(row, { application: 'applied' }, 'alpha');
    const history = ctx.history();
    ctx.check('applied 且磁盘 2.0.0 ⇒ updated', result === 'updated' && row.status === 'updated', {
      result,
      status: row.status,
      note: row.note,
    });
    ctx.check(
      '历史记录 1 条 1.0.0 → 2.0.0',
      history.length === 1 && history[0].from === '1.0.0' && history[0].to === '2.0.0',
      history,
    );
  },
);

test(
  'actions/self-malformed-result',
  'upgradeAction(self): updateBundle 返回 undefined 不得判成功/写 succeeded 状态',
  async (ctx) => {
    const tracked = trackedRow(SELF_NAME, '1.0.0', `npm:${SELF_NAME}@1.0.0`);
    const manager = makeManager(ctx, { versions: ['2.0.0'], update: () => undefined });
    const bundle = { name: SELF_NAME, version: '1.0.0', source: `npm:${SELF_NAME}@1.0.0`, update: 'registry' };
    const before = report.installSeq;

    const { result, error } = await callUpgrade(ctx, SELF_NAME, bundle, manager, tracked);
    const state = readSelfUpdateState();

    ctx.check('不抛出异常', !error, error ? error.message : 'ok');
    ctx.check('result 不是 ok:true/updated', !(result?.ok === true && result?.status === 'updated'), result);
    ctx.check('self-update 状态文件 phase 不是 succeeded', state?.phase !== 'succeeded', state);
    ctx.check('row 未标记 updated', tracked.status !== 'updated', { status: tracked.status, note: tracked.note });
    ctx.check('installSeq 未推进', report.installSeq === before, { before, after: report.installSeq });
    ctx.check('updateBundle 调用一次', manager.calls.updateBundle.length === 1, manager.calls.updateBundle);
  },
);

test(
  'actions/npm-malformed-result',
  'upgradeAction(npm): 宿主返回 undefined 不得判成功/写历史',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.0.0', 'npm:alpha@1.0.0');
    const manager = makeManager(ctx, { versions: ['2.0.0'], update: () => undefined });
    const bundle = { name: 'alpha', version: '1.0.0', source: 'npm:alpha@1.0.0', update: 'registry' };
    const before = report.installSeq;

    const { result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked);

    ctx.check(
      '无 const TypeError',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('result 不是 ok:true/updated', !(result?.ok === true && result?.status === 'updated'), result);
    ctx.check('row 未标记 updated', tracked.status !== 'updated', { status: tracked.status, note: tracked.note });
    ctx.check('row.from 不是失败目标 2.0.0', tracked.from !== '2.0.0', { from: tracked.from, to: tracked.to });
    ctx.check('不写历史', ctx.history().length === 0, ctx.history());
    ctx.check('installSeq 未推进', report.installSeq === before, { before, after: report.installSeq });
  },
);

test(
  'actions/release-malformed-result',
  'upgradeAction(release): installBundle 返回 undefined 不得判成功/写历史',
  async (ctx) => {
    const owner = 'example';
    const repo = 'repo-malformed';
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.0.0', `github:${owner}/${repo}`);
    const manager = makeManager(ctx, { install: () => undefined });
    const bundle = { name: 'alpha', version: '1.0.0', source: `github:${owner}/${repo}`, update: 'git' };
    const { impl } = releaseFetch(owner, repo, 'v2.0.0');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = impl;
    const before = report.installSeq;

    let result = null;
    let error = null;
    try {
      ({ result, error } = await callUpgrade(ctx, 'alpha', bundle, manager, tracked));
    } finally {
      globalThis.fetch = originalFetch;
      githubReleaseCache.clear();
    }

    ctx.check(
      '无 const TypeError',
      !error && !/Assignment to constant variable/.test(String(result?.error ?? '')),
      error ? `thrown: ${error.message}` : (result?.error ?? 'ok'),
    );
    ctx.check('result 不是 ok:true/updated', !(result?.ok === true && result?.status === 'updated'), result);
    ctx.check('row 未标记 updated', tracked.status !== 'updated', { status: tracked.status, note: tracked.note });
    ctx.check('不写历史', ctx.history().length === 0, ctx.history());
    ctx.check('installSeq 未推进', report.installSeq === before, { before, after: report.installSeq });
  },
);

/* ------------------------------------------------------------------ *
 * 3) Failed text must not become pseudo-success / pseudo-skip
 * ------------------------------------------------------------------ */

test(
  'results/failed-text-not-success',
  'failed 文本含 "not a version newer" / "incompatible" 不得伪成功或假跳过',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.0.0');

    // 1. Disk still old + "not a version newer" ⇒ real failure.
    let row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    let result = await applyUpdateResult(
      row,
      {
        application: 'failed',
        error: { code: 'invalid-spec', message: '2.0.0 is not a version newer than 1.0.0' },
      },
      'alpha',
    );
    ctx.check('磁盘 1.0.0 + "not a version newer" ⇒ failed', result === 'failed' && row.status === 'failed', {
      result,
      status: row.status,
      note: row.note,
    });
    ctx.check('  └ 不写历史', ctx.history().length === 0, ctx.history());

    // 2. Free-text "incompatible" on an old disk ⇒ real failure, not a skip.
    row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    result = await applyUpdateResult(
      row,
      { application: 'failed', error: { code: 'invalid-spec', message: 'x incompatible y' } },
      'alpha',
    );
    ctx.check(
      '磁盘 1.0.0 + free-text "incompatible" ⇒ failed（非 skipped）',
      result === 'failed' && row.status === 'failed' && row.note !== 'incompatible-host',
      { result, status: row.status, note: row.note },
    );
    ctx.check('  └ 不写入 blockedVersions', !blockedVersions.has('alpha'), [...blockedVersions.keys()]);

    // 3. Disk equals target + Host's invalid-spec/not-newer refusal ⇒ never "updated".
    ctx.writeInstalled('alpha', '2.0.0');
    row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    result = await applyUpdateResult(
      row,
      {
        application: 'failed',
        error: { code: 'invalid-spec', message: '2.0.0 is not a version newer than 1.0.0' },
      },
      'alpha',
    );
    ctx.check(
      '磁盘 2.0.0 + invalid-spec/not-newer ⇒ 不是 updated（允许 current/failed）',
      result !== 'updated' && row.status !== 'updated',
      { result, status: row.status, note: row.note },
    );
    ctx.check('  └ 不写历史', ctx.history().length === 0, ctx.history());

    // 4. Disk equals target + free-text "incompatible" (no Host code) ⇒ failure, not skip.
    row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];
    result = await applyUpdateResult(
      row,
      { application: 'failed', error: { message: 'x incompatible y' } },
      'alpha',
    );
    ctx.check(
      '磁盘 2.0.0 + free-text "incompatible" ⇒ failed（非 skipped）',
      result === 'failed' && row.status === 'failed' && row.note !== 'incompatible-host',
      { result, status: row.status, note: row.note },
    );
    ctx.check('  └ 不写入 blockedVersions', !blockedVersions.has('alpha'), [...blockedVersions.keys()]);
  },
);

test(
  'results/legit-incompatible-code',
  '显式 incompatible-version 错误码仍正常判为不兼容跳过（正向对照）',
  async (ctx) => {
    ctx.writeInstalled('alpha', '1.0.0');
    const row = { name: 'alpha', status: 'current', from: '1.0.0', to: '2.0.0' };
    report.plugins = [row];

    const result = await applyUpdateResult(
      row,
      {
        application: 'failed',
        error: {
          code: 'incompatible-version',
          incompatible: [{ requirements: { 'engines.dsh': '>=99.0.0' }, runtimeVersion: '1.0.0' }],
        },
      },
      'alpha',
    );

    ctx.check('显式 incompatible-version ⇒ incompatible', result === 'incompatible', result);
    ctx.check(
      'row skipped + note incompatible-host',
      row.status === 'skipped' && row.note === 'incompatible-host',
      { status: row.status, note: row.note, requiresHost: row.requiresHost, hostVersion: row.hostVersion },
    );
    ctx.check('不写更新历史', ctx.history().length === 0, ctx.history());
    ctx.check('记录 blockedVersions[alpha]', blockedVersions.has('alpha'), [...blockedVersions.keys()]);
  },
);

/* ------------------------------------------------------------------ *
 * 4) Market / registry version selection
 * ------------------------------------------------------------------ */

test(
  'market/multi-source-highest',
  'readSources: 多源乱序/defaultVersion<versions 取最高版本',
  async (ctx) => {
    const entry = (name, defaultVersion, versions) => ({
      name,
      defaultVersion,
      versions: versions.map((version) => ({ version, install: { spec: `${name}@${version}` } })),
      installation: { status: 'listed' },
    });
    const fakeMarket = (map) => ({
      listIndexes: () => Object.keys(map).map((url, i) => ({ url, title: `src-${i}` })),
      search: async (url) => ({ entries: map[url], nextOffset: null }),
    });
    const scenarios = [
      [
        '两源乱序：1.9.0 在前、1.10.0 在后 ⇒ 1.10.0',
        {
          'https://a.invalid/index.json': [entry('alpha', '1.9.0', ['1.9.0'])],
          'https://b.invalid/index.json': [entry('alpha', '1.10.0', ['1.10.0'])],
        },
        'alpha',
        '1.10.0',
      ],
      [
        '两源乱序：1.10.0 在前、1.9.0 在后 ⇒ 1.10.0',
        {
          'https://a.invalid/index.json': [entry('alpha', '1.10.0', ['1.10.0'])],
          'https://b.invalid/index.json': [entry('alpha', '1.9.0', ['1.9.0'])],
        },
        'alpha',
        '1.10.0',
      ],
      [
        'defaultVersion(1.9.0) < versions 最高(1.10.0) ⇒ 1.10.0',
        {
          'https://a.invalid/index.json': [entry('beta', '1.9.0', ['1.9.0', '1.10.0'])],
        },
        'beta',
        '1.10.0',
      ],
      [
        '首个版本不可解析("nightly") 不遮蔽 2.0.0（稳健性）',
        {
          'https://a.invalid/index.json': [entry('gamma', 'nightly', ['nightly', '2.0.0'])],
        },
        'gamma',
        '2.0.0',
      ],
    ];

    for (const [label, map, name, expected] of scenarios) {
      sourceCache.clear();
      report.sources = [];
      report.errors = [];
      const out = await readSources(fakeMarket(map));
      const got = out.entries.get(name)?.version ?? null;
      ctx.check(label, got === expected, { expected, got, entry: out.entries.get(name) ?? null });
    }
  },
);

test(
  'versions/pick-registry-highest',
  'pickRegistryVersion: [1.9.0, 1.10.0] 取 1.10.0（顺序无关）',
  async (ctx) => {
    const asc = pickRegistryVersion({
      status: 'listed',
      versions: [
        { version: '1.9.0', bundle: true },
        { version: '1.10.0', bundle: true },
      ],
    });
    ctx.check('[1.9.0, 1.10.0] ⇒ 1.10.0', asc.version === '1.10.0', asc);

    const desc = pickRegistryVersion({
      status: 'listed',
      versions: [
        { version: '1.10.0', bundle: true },
        { version: '1.9.0', bundle: true },
      ],
    });
    ctx.check('[1.10.0, 1.9.0] ⇒ 1.10.0', desc.version === '1.10.0', desc);
  },
);

/* ------------------------------------------------------------------ *
 * 5) Restore guard: only current===from or current===to(failed) may restore
 * ------------------------------------------------------------------ */

test(
  'restore/third-party-version-refused',
  'restorePoint: 第三方中间版本 1.5.0 默认拒绝恢复且不改动磁盘',
  async (ctx) => {
    const { checkpoint } = await setupCheckpoint(ctx);
    ctx.writeInstalled('alpha', '1.5.0');
    const bundle15 = { name: 'alpha', version: '1.5.0', source: 'npm:alpha@1.5.0', update: 'registry' };

    let result = null;
    let thrown = null;
    try {
      result = await restorePoint(null, 'alpha', checkpoint, bundle15);
    } catch (error) {
      thrown = error;
    }
    const refused = Boolean(thrown) || result?.ok === false;
    ctx.check(
      '无 force 时 current=1.5.0（不属于 {from,to}）⇒ 拒绝',
      refused,
      thrown ? `threw: ${thrown.message}` : result,
    );
    const disk = await installedVersionOnDisk(ctx.profile, 'alpha').catch(() => null);
    ctx.check('拒绝后磁盘仍为 1.5.0（未被覆盖）', disk === '1.5.0', { disk, result });
  },
);

test(
  'restore/action-refuses-third-party',
  'restorePointAction: 第三方中间版本 1.5.0 默认拒绝恢复且不改动磁盘',
  async (ctx) => {
    const { checkpoint } = await setupCheckpoint(ctx);
    ctx.writeInstalled('alpha', '1.5.0');
    const tracked = trackedRow('alpha', '1.5.0', 'npm:alpha@1.5.0');
    report.plugins = [tracked];
    const bundle15 = { name: 'alpha', version: '1.5.0', source: 'npm:alpha@1.5.0', update: 'registry' };

    let result = null;
    let thrown = null;
    try {
      result = await restorePointAction(envStub(), 'alpha', { id: checkpoint.id }, acFor(bundle15, null));
    } catch (error) {
      thrown = error;
    }
    const refused = Boolean(thrown) || result?.ok === false;
    ctx.check(
      'restorePointAction 无 force 时拒绝 current=1.5.0',
      refused,
      thrown ? `threw: ${thrown.message}` : result,
    );
    const disk = await installedVersionOnDisk(ctx.profile, 'alpha').catch(() => null);
    ctx.check('磁盘仍为 1.5.0（未被覆盖）', disk === '1.5.0', { disk, result });
    ctx.check('row 未被标记 updated', tracked.status !== 'updated', {
      status: tracked.status,
      note: tracked.note,
    });
    ctx.check('拒绝时不写更新历史', ctx.history().length === 0, ctx.history());
  },
);

test(
  'restore/current-equals-from-allowed',
  'restorePoint: current===from 的正常恢复仍被允许',
  async (ctx) => {
    const { bundle, checkpoint } = await setupCheckpoint(ctx);

    let result = null;
    let thrown = null;
    try {
      result = await restorePoint(null, 'alpha', checkpoint, bundle);
    } catch (error) {
      thrown = error;
    }
    ctx.check(
      'current=from=1.0.0 ⇒ 恢复允许（ok:true）',
      !thrown && result?.ok === true,
      thrown ? `threw: ${thrown.message}` : result,
    );
    const disk = await installedVersionOnDisk(ctx.profile, 'alpha').catch(() => null);
    ctx.check('磁盘版本为 1.0.0', disk === '1.0.0', disk);
  },
);

test(
  'restore/current-equals-to-needs-recovery-allowed',
  'restorePoint: current===to 且 checkpoint 为 needs-recovery 时仍被允许',
  async (ctx) => {
    const { checkpoint } = await setupCheckpoint(ctx);
    ctx.writeInstalled('alpha', '2.0.0');
    await setCheckpointStatus(ctx.profile, checkpoint.id, 'needs-recovery');
    const bundle2 = { name: 'alpha', version: '2.0.0', source: 'npm:alpha@2.0.0', update: 'registry' };

    let result = null;
    let thrown = null;
    try {
      result = await restorePoint(null, 'alpha', checkpoint, bundle2);
    } catch (error) {
      thrown = error;
    }
    ctx.check(
      'current=to=2.0.0 + needs-recovery ⇒ 恢复允许（ok:true）',
      !thrown && result?.ok === true,
      thrown ? `threw: ${thrown.message}` : result,
    );
    const disk = await installedVersionOnDisk(ctx.profile, 'alpha').catch(() => null);
    ctx.check('磁盘已还原为 1.0.0', disk === '1.0.0', disk);
  },
);

/* ------------------------------------------------------------------ *
 * Runner
 * ------------------------------------------------------------------ */

const results = [];
for (const item of tests) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-audit-p0-'));
  const envSnapshot = snapshotEnv();
  let ctx = null;
  const started = Date.now();
  try {
    ctx = makeCtx(root);
    resetModuleState();
    await item.fn(ctx);
    const failedChecks = ctx.checks.filter((check) => !check.pass);
    results.push({
      id: item.id,
      name: item.name,
      status: failedChecks.length === 0 ? 'PASS' : 'FAIL',
      checks: ctx.checks,
      ms: Date.now() - started,
    });
  } catch (error) {
    results.push({
      id: item.id,
      name: item.name,
      status: 'FAIL',
      checks: ctx?.checks ?? [],
      fatal: preview(error),
      ms: Date.now() - started,
    });
  } finally {
    try {
      restoreEnv(envSnapshot);
      blockedVersions.clear();
      sourceCache.clear();
      githubReleaseCache.clear();
    } finally {
      try {
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        /* best-effort cleanup; the directory is under os.tmpdir() */
      }
    }
  }
}

let totalChecks = 0;
let failedChecks = 0;
let failedTests = 0;
for (const result of results) {
  totalChecks += result.checks.length;
  const failed = result.checks.filter((check) => !check.pass);
  failedChecks += failed.length;
  if (result.status === 'FAIL') failedTests += 1;
  console.log(`${result.status}  ${result.id}  —  ${result.name}  (${result.ms}ms)`);
  if (result.fatal) console.log(`      FATAL: ${result.fatal}`);
  for (const check of failed) console.log(`      ✗ ${check.label}\n          actual: ${check.actual}`);
}

console.log('');
console.log(
  `TOTAL tests ${results.length} (PASS ${results.length - failedTests}, FAIL ${failedTests}), checks ${totalChecks} (PASS ${totalChecks - failedChecks}, FAIL ${failedChecks})`,
);
console.log('所有测试目录均创建于 os.tmpdir() 并已在 finally 中清理；真实 profile 未被触碰。');
process.exitCode = failedTests > 0 ? 1 : 0;
