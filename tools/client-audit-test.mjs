#!/usr/bin/env node
/**
 * Client state regression checks for the 1.2.2 audit fixes.
 *
 * client.js is a browser module with closure-private state, so this harness
 * loads the real module factory with a tiny React-compatible renderer, a fake
 * locale service and scripted fetch responses. It drives the real UpdaterPage
 * hooks and event handlers, then asserts what the user would see.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.resolve(here, '..', 'client.js');
const source = fs.readFileSync(clientPath, 'utf8');

// ---------------------------------------------------------------- mini React
const Fragment = Symbol('Fragment');
const instances = new Map();
const effectSlots = new Map();
const runtimeErrors = [];
let currentInstance = null;
let pendingEffects = [];
let renderQueued = false;
let destroyed = false;
let rootOutput = null;

function createElement(type, props, ...children) {
  const flat = [];
  const push = (child) => {
    if (Array.isArray(child)) {
      for (const item of child) push(item);
      return;
    }
    if (child === null || child === undefined || typeof child === 'boolean') return;
    flat.push(child);
  };
  for (const child of children) push(child);
  return {
    type,
    key: props && props.key !== undefined && props.key !== null ? String(props.key) : null,
    props: props ? { ...props } : {},
    children: flat,
  };
}

function scheduleRender() {
  if (destroyed || renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => {
    renderQueued = false;
    if (!destroyed) renderRoot();
  });
}

function useState(initial) {
  const inst = currentInstance;
  assert.ok(inst, 'useState called outside a component');
  const index = inst.cursor++;
  if (!(index in inst.hooks)) {
    inst.hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
  }
  const slot = inst.hooks[index];
  const setState = (next) => {
    const value = typeof next === 'function' ? next(slot.value) : next;
    if (Object.is(value, slot.value)) return;
    slot.value = value;
    scheduleRender();
  };
  return [slot.value, setState];
}

function useRef(initial) {
  const inst = currentInstance;
  assert.ok(inst, 'useRef called outside a component');
  const index = inst.cursor++;
  if (!(index in inst.hooks)) inst.hooks[index] = { current: initial };
  return inst.hooks[index];
}

function sameDeps(left, right) {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (!Object.is(left[i], right[i])) return false;
  }
  return true;
}

function useEffect(fn, deps) {
  const inst = currentInstance;
  assert.ok(inst, 'useEffect called outside a component');
  const index = inst.cursor++;
  const key = `${inst.path}#${index}`;
  const previous = effectSlots.get(key);
  const nextDeps = deps === undefined ? null : deps;
  if (previous && nextDeps !== null && previous.deps !== null && sameDeps(previous.deps, nextDeps)) return;
  pendingEffects.push({ key, fn, deps: nextDeps });
}

function flushEffects() {
  const scheduled = pendingEffects;
  pendingEffects = [];
  for (const effect of scheduled) {
    const previous = effectSlots.get(effect.key);
    if (previous && typeof previous.cleanup === 'function') {
      try {
        previous.cleanup();
      } catch (error) {
        runtimeErrors.push(error);
      }
    }
    let cleanup;
    try {
      cleanup = effect.fn();
    } catch (error) {
      runtimeErrors.push(error);
    }
    effectSlots.set(effect.key, { deps: effect.deps, cleanup });
  }
}

function renderChildren(children, basePath) {
  const out = [];
  children.forEach((child, index) => {
    const key = child && typeof child === 'object' && child.key !== null ? child.key : null;
    const segment = key !== null ? `k${key}` : `i${index}`;
    const rendered = renderNode(child, `${basePath}/${segment}`);
    if (rendered !== null) out.push(rendered);
  });
  return out;
}

function renderNode(node, nodePath) {
  if (node === null || node === undefined || typeof node === 'boolean') return null;
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return renderChildren(node, nodePath);
  if (node.type === Fragment) return renderChildren(node.children, `${nodePath}/f`);
  if (typeof node.type === 'function') {
    let inst = instances.get(nodePath);
    if (!inst) {
      inst = { path: nodePath, hooks: [], cursor: 0 };
      instances.set(nodePath, inst);
    }
    const previous = currentInstance;
    currentInstance = inst;
    inst.cursor = 0;
    let output;
    try {
      output = node.type(node.props || {});
    } finally {
      currentInstance = previous;
    }
    return renderNode(output, `${nodePath}/o`);
  }
  return {
    kind: 'host',
    type: node.type,
    props: node.props || {},
    children: renderChildren(node.children, nodePath),
  };
}

function renderRoot() {
  pendingEffects = [];
  try {
    rootOutput = renderNode({ type: UpdaterPage, props: {}, key: null, children: [] }, 'root');
  } catch (error) {
    runtimeErrors.push(error);
    return;
  }
  flushEffects();
}

const React = { Fragment, createElement, useState, useRef, useEffect };

// --------------------------------------------------------------- tree helpers
function collectHosts(node, out = []) {
  if (node === null || node === undefined || typeof node === 'string') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectHosts(child, out);
    return out;
  }
  if (node.kind === 'host') {
    out.push(node);
    for (const child of node.children) collectHosts(child, out);
  }
  return out;
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return node.children.map(textOf).join('');
}

function findHost(predicate) {
  return collectHosts(rootOutput).find(predicate) || null;
}

function findClass(name) {
  return findHost((node) => String(node.props.className || '').split(/\s+/).includes(name));
}

function findButton(label) {
  return findHost((node) => node.type === 'button' && textOf(node).includes(label));
}

function clickButton(label) {
  const button = findButton(label);
  assert.ok(button, `button not found: ${label}`);
  assert.ok(typeof button.props.onClick === 'function', `button has no onClick: ${label}`);
  return button.props.onClick({ preventDefault() {}, stopPropagation() {} });
}

function footerText() {
  const info = findClass('dsu-footinfo');
  return info ? textOf(info) : '';
}

function toast() {
  return findClass('dsu-toast');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(label, predicate, timeout = 1500) {
  const start = Date.now();
  for (;;) {
    if (runtimeErrors.length > 0) throw runtimeErrors[0];
    if (predicate()) return;
    if (Date.now() - start > timeout) throw new Error(`waitFor timed out: ${label}`);
    await sleep(5);
  }
}

// ------------------------------------------------------------- fake locale
function createLocale(initialActive = 'zh') {
  const locales = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'];
  let active = initialActive;
  let revision = 0;
  let override = null;
  const listeners = new Set();
  const dictionaries = new Map();
  const current = () => override ?? Object.freeze({ active, locales: [...locales], revision });
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const publish = () => {
    revision += 1;
    notify();
  };
  return {
    getSnapshot: current,
    getLocale: current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    register(namespace, locale, dict) {
      assert.ok(!dictionaries.has(`${namespace}:${locale}`), `duplicate locale registration: ${locale}`);
      dictionaries.set(`${namespace}:${locale}`, dict);
      publish();
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        dictionaries.delete(`${namespace}:${locale}`);
        publish();
      };
    },
    bind(namespace) {
      return (key) => {
        const chain = active === 'zh' ? ['zh', 'en'] : [active, 'en'];
        for (const locale of [...new Set(chain)]) {
          const dict = dictionaries.get(`${namespace}:${locale}`);
          if (dict && typeof dict[key] === 'string') return dict[key];
        }
        return key;
      };
    },
    // test controls
    switchTo(next) {
      active = next;
      publish();
    },
    setOverride(next) {
      override = next;
    },
    bump() {
      publish();
    },
    currentRevision() {
      return revision;
    },
    dictionary(locale) {
      return dictionaries.get(`dsh-updater:${locale}`);
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

// ---------------------------------------------------------- scripted fetch
const NOW = Date.now();

function plugin(name, overrides = {}) {
  return {
    name,
    version: '1.0.0',
    from: '1.0.0',
    to: '',
    status: 'current',
    category: 'registry',
    source: `npm:${name}`,
    note: '',
    installedAt: NOW - 3_600_000,
    links: {},
    deps: { missing: [], optionalMissing: [], installable: [] },
    runtime: { total: 1, failed: 0, rows: [] },
    ...overrides,
  };
}

const ALPHA = plugin('alpha', { version: '1.0.0' });
const BETA = plugin('beta', { version: '2.0.0', from: '2.0.0' });
const GAMMA = plugin('gamma', { version: '3.0.0' });
const EPSILON = plugin('epsilon', { version: '5.0.0', from: '5.0.0' });
const DELTA_BLOCKED = plugin('delta', {
  version: '4.0.0',
  status: 'skipped',
  note: 'incompatible-host',
  requiresHost: '>=9.0.0',
  hostVersion: '1.2.2',
});
const LOCAL_UNKNOWN = plugin('private-local', {
  version: '1.0.0',
  from: '1.0.0',
  status: 'current',
  category: 'local',
  source: 'file:C:/private/private-local',
  note: 'not-updatable',
  links: { localPath: 'C:/private/private-local' },
});

function makeReport(overrides = {}) {
  return {
    ok: true,
    running: false,
    phase: '',
    installSeq: 1,
    startedAt: NOW - 10_000,
    finishedAt: NOW,
    plugins: [ALPHA, BETA],
    errors: [],
    ignored: 0,
    settings: { autoCheck: true, intervalMinutes: 120, checkOnStartup: true, autoUpdate: true, ignoredChecks: [] },
    sources: [],
    sync: null,
    accountSync: null,
    upgradeAll: null,
    runtime: { capabilities: { pluginManager: { methods: {} } } },
    retryingSources: false,
    ...overrides,
  };
}

const baseReport = makeReport();
const accountPayload = {
  ok: true,
  account: { available: true, signedIn: true, userId: 'audit-user', deviceId: 'audit-device' },
  snapshot: { exists: true, savedAt: NOW - 60_000, count: 2 },
  root: '/tmp/dsh-updater-audit',
  syncedFolder: null,
};
const previewPayload = {
  ok: true,
  source: 'account',
  items: [
    { name: 'alpha', version: '1.0.0', compatible: true, installed: false, local: false, portable: true, installSpec: 'alpha@1.0.0', spec: 'alpha@1.0.0', displaySpec: 'alpha@1.0.0' },
    { name: 'beta', version: '2.0.0', compatible: true, installed: false, local: false, portable: true, installSpec: 'beta@2.0.0', spec: 'beta@2.0.0', displaySpec: 'beta@2.0.0' },
    { name: 'gamma', version: '3.0.0', compatible: true, installed: true, local: false, portable: true, installSpec: 'gamma@3.0.0', spec: 'gamma@3.0.0', displaySpec: 'gamma@3.0.0' },
    { name: 'epsilon', version: '5.0.0', compatible: true, installed: false, local: true, portable: true, installSpec: 'epsilon@5.0.0', spec: 'epsilon@5.0.0', displaySpec: 'epsilon@5.0.0' },
    { name: 'zeta', version: '6.0.0', compatible: false, installed: false, local: false, portable: true, installSpec: 'zeta@6.0.0', spec: 'zeta@6.0.0', displaySpec: 'zeta@6.0.0' },
  ],
};

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function createFetchController() {
  const state = {
    currentReport: baseReport,
    statusScript: [],
    pendingStatus: [],
    applyMode: null,
    applyReport: null,
    checkReport: null,
    statusCalls: 0,
    checkCalls: 0,
    applyCalls: 0,
    actionCalls: [],
    unexpected: [],
  };
  const statusResponse = () => {
    const next = state.statusScript.shift();
    if (next && next.defer) {
      return new Promise((resolve) => {
        state.pendingStatus.push((report) => resolve(jsonResponse(200, { ok: true, report })));
      });
    }
    return jsonResponse(200, { ok: true, report: next ? next.report : state.currentReport });
  };
  const fetchStub = async (url, init = {}) => {
    const target = String(url).split('?')[0];
    const method = String(init.method || 'GET').toUpperCase();
    if (method === 'GET' && target === 'api/dsh-updater/status') {
      state.statusCalls += 1;
      return statusResponse();
    }
    if (method === 'POST' && target === 'api/dsh-updater/check') {
      state.checkCalls += 1;
      if (state.checkReport) state.currentReport = state.checkReport;
      return jsonResponse(200, { ok: true, report: state.currentReport });
    }
    if (method === 'GET' && target === 'api/dsh-updater/account') {
      return jsonResponse(200, accountPayload);
    }
    if (method === 'GET' && target === 'api/dsh-updater/account/preview') {
      return jsonResponse(200, previewPayload);
    }
    if (method === 'POST' && target === 'api/dsh-updater/account/apply') {
      state.applyCalls += 1;
      if (!state.applyMode || !state.applyReport) throw new Error('apply called without a scripted mode');
      state.currentReport = state.applyReport;
      return jsonResponse(state.applyMode === 'accept' ? 202 : 200, { ok: true, report: state.applyReport });
    }
    if (method === 'POST' && target === 'api/dsh-updater/action') {
      const body = JSON.parse(String(init.body ?? '{}'));
      state.actionCalls.push(body);
      const previous = Array.isArray(state.currentReport.settings?.ignoredChecks)
        ? state.currentReport.settings.ignoredChecks
        : [];
      const key = `${body.name}@${body.version}`;
      const ignoredChecks = body.action === 'ignore-unverified'
        ? [...new Set([...previous, key])]
        : body.action === 'restore-unverified'
          ? previous.filter((entry) => entry !== key)
          : previous;
      const settings = { ...(state.currentReport.settings ?? {}), ignoredChecks };
      state.currentReport = { ...state.currentReport, settings };
      return jsonResponse(200, {
        ok: true,
        action: { ok: true, status: body.action === 'ignore-unverified' ? 'ignored' : 'restored', version: body.version },
        report: state.currentReport,
      });
    }
    state.unexpected.push(`${method} ${target}`);
    throw new Error(`unexpected fetch: ${method} ${target}`);
  };
  return { state, fetchStub };
}

// ----------------------------------------------------------- load client.js
let moduleDefinition = null;
let UpdaterPage = null;
const windowListeners = new Map();
const windowObject = {
  __ModuleLoader__: {
    load(definition) {
      moduleDefinition = definition;
    },
  },
  innerWidth: 1280,
  location: { reload() {} },
  addEventListener(type, listener) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(listener);
  },
  removeEventListener(type, listener) {
    const set = windowListeners.get(type);
    if (set) set.delete(listener);
  },
};
const documentObject = {
  hidden: false,
  querySelector() {
    return null;
  },
  createElement() {
    return { style: {}, dataset: {}, appendChild() {}, remove() {}, setAttribute() {}, click() {} };
  },
  body: { appendChild() {} },
};
const navigatorObject = { userAgent: 'dsh-client-audit/1.0', maxTouchPoints: 0, clipboard: null };
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;
let pollTimer = null;

const loadClient = new Function(
  'window',
  'document',
  'navigator',
  'fetch',
  'setInterval',
  'clearInterval',
  'requestAnimationFrame',
  'getComputedStyle',
  'console',
  source,
);

// ------------------------------------------------------------------- tests
async function main() {
  const locale = createLocale('zh');
  const { state, fetchStub } = createFetchController();
  const ctxEffects = [];
  const registeredSlots = [];
  const ctx = {
    get(name) {
      return name === 'locale' ? locale : undefined;
    },
    effect(fn) {
      ctxEffects.push({ cleanup: fn() });
    },
    slots: {
      inject(name, factory) {
        factory();
      },
      register(meta, component) {
        registeredSlots.push({ meta, component });
        if (meta.name === 'main' && meta.key === 'updater') UpdaterPage = component;
        return () => {};
      },
    },
  };
  loadClient(
    windowObject,
    documentObject,
    navigatorObject,
    fetchStub,
    (fn, ms) => {
      const id = { fn, ms, cleared: false };
      if (ms === 30000) pollTimer = id;
      return id;
    },
    (id) => {
      if (id) id.cleared = true;
    },
    () => 0,
    () => ({ color: 'rgb(255, 255, 255)' }),
    console,
  );

  assert.ok(moduleDefinition, 'client module was not registered');
  assert.equal(moduleDefinition.id, 'dsh-panel-updater');
  const plugin = moduleDefinition.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  assert.equal(typeof plugin.apply, 'function');
  assert.equal(typeof plugin.shouldCheckOnOpen, 'function');
  const scheduled = {
    autoCheck: true,
    schedule: { autoCheck: true, nextCheckAt: NOW + 7_200_000 },
  };
  const scheduledRuntime = { capabilities: { pluginManager: { methods: {} } }, schedule: scheduled.schedule };
  assert.equal(plugin.shouldCheckOnOpen(makeReport({
    finishedAt: NOW - 3_600_000,
    runtime: scheduledRuntime,
  }), NOW), false, 'a live Host schedule must own freshness instead of a panel-open check');
  assert.equal(plugin.shouldCheckOnOpen(makeReport({
    finishedAt: NOW,
    plugins: [{ ...ALPHA, status: 'updated' }],
    runtime: scheduledRuntime,
  }), NOW), false, 'a fresh background result with an updated row must not recheck on open');
  assert.equal(plugin.shouldCheckOnOpen(makeReport({
    finishedAt: NOW - 4 * 60_000,
  }), NOW), false, 'a fresh report stays read-only when no schedule is active');
  assert.equal(plugin.shouldCheckOnOpen(makeReport({
    settings: { autoCheck: false, intervalMinutes: 120, checkOnStartup: true, autoUpdate: true },
    finishedAt: NOW - 6 * 60_000,
  }), NOW), true, 'with scheduled checks off, a report older than five minutes checks on open');
  assert.equal(plugin.shouldCheckOnOpen(makeReport({
    running: true,
    runtime: scheduledRuntime,
  }), NOW), false, 'an already-running check is never duplicated');
  assert.equal(plugin.shouldCheckOnOpen(null, NOW), false, 'a failed or missing initial GET must not trigger a POST check');
  plugin.apply(ctx);
  assert.ok(UpdaterPage, 'main slot was not registered');
  assert.ok(pollTimer, 'status poll was not registered');
  assert.ok(locale.dictionary('zh'), 'zh dictionary was not registered');
  assert.ok(locale.dictionary('en'), 'en dictionary was not registered');

  renderRoot();
  await waitFor('initial plugin list', () => footerText().includes('共 2 个插件'));
  assert.equal(textOf(findHost((node) => node.type === 'h1')), '更新器');
  assert.equal(state.unexpected.length, 0, `unexpected requests: ${state.unexpected.join(', ')}`);

  // ---------------------------------------------------- open account picker
  clickButton('同步与自检');
  await waitFor('settings sheet opens', () => Boolean(findClass('dsu-overlay')));
  clickButton('账号快照');
  await waitFor('account button visible', () => Boolean(findButton('从账号同步')));
  clickButton('从账号同步');
  await waitFor('account picker visible', () => Boolean(findClass('dsu-picker')));
  assert.ok(findButton('安装所选 (3)'), 'picker should preselect all portable items, including local ones');
  assert.ok(textOf(findClass('dsu-picker')).includes('已选 3 / 3 个可安装'));

  // ------------------------- 202 accepted: no early success, running state
  const runningReport = makeReport({
    plugins: [ALPHA, BETA],
    accountSync: { running: true, startedAt: Date.now(), finishedAt: null, total: 3, items: [], error: null },
  });
  const finalReport = makeReport({
    plugins: [ALPHA, BETA, EPSILON],
    accountSync: {
      running: false,
      startedAt: Date.now() - 1200,
      finishedAt: Date.now(),
      total: 3,
      items: [
        { name: 'alpha', status: 'installed' },
        { name: 'beta', status: 'installed' },
        { name: 'epsilon', status: 'installed' },
      ],
      error: null,
    },
  });
  state.applyMode = 'accept';
  state.applyReport = runningReport;
  state.statusScript = [{ report: runningReport }, { report: finalReport }];
  const applyPromise = clickButton('安装所选 (3)');
  assert.ok(applyPromise && typeof applyPromise.then === 'function', 'apply handler should return a promise');
  await waitFor('picker closes after accepted 202', () => !findClass('dsu-picker'));
  await sleep(20);
  assert.equal(toast(), null, 'running must not show a success toast');
  assert.equal(footerText().includes('共 2 个插件'), true, 'running must not pretend the plugins are installed yet');
  const savingButton = findButton('正在处理…');
  assert.ok(savingButton, 'save button should show busy while apply runs');
  assert.equal(savingButton.props.disabled, true);
  const pullWhileRunning = findButton('从账号同步');
  assert.ok(pullWhileRunning, 'pull button should remain visible while apply runs');
  assert.equal(pullWhileRunning.props.disabled, true, 'pull must be disabled while accountSync runs');
  assert.equal(findButton('保存到账号'), null, 'save button must not look idle during apply');
  await applyPromise;
  await waitFor('final report rendered', () => footerText().includes('共 3 个插件'));
  const successToast = toast();
  assert.ok(successToast, 'final apply summary toast should appear');
  const successText = textOf(successToast);
  assert.ok(successText.includes('同步完成：实际安装 3 个'), `unexpected summary: ${successText}`);
  assert.ok(!String(successToast.props.className).includes(' bad'));
  assert.ok(!String(successToast.props.className).includes(' info'));
  assert.equal(findClass('dsu-picker'), null, 'selection should be cleared after completion');
  const saveAfter = findButton('保存到账号');
  assert.ok(saveAfter);
  assert.notEqual(saveAfter.props.disabled, true, 'account controls should unlock after completion');
  const pullAfter = findButton('从账号同步');
  assert.ok(pullAfter);
  assert.notEqual(pullAfter.props.disabled, true);
  assert.equal(state.statusCalls >= 2, true);

  // --------------------------- HTTP 200 already running: keep selection, info
  clickButton('从账号同步');
  await waitFor('picker reopens', () => Boolean(findClass('dsu-picker')));
  assert.ok(findButton('安装所选 (3)'));
  const rejectedReport = makeReport({
    plugins: [ALPHA, BETA],
    accountSync: { running: true, startedAt: Date.now(), finishedAt: null, total: 0, items: [], error: null },
  });
  state.applyMode = 'reject';
  state.applyReport = rejectedReport;
  const startedRejected = clickButton('安装所选 (3)');
  await startedRejected;
  await sleep(20);
  const rejectMessage = '已有同步任务正在运行，本次未提交；完成后会自动刷新，请稍后重试。';
  const picker = findClass('dsu-picker');
  assert.ok(picker, 'picker must stay open when the host did not accept the request');
  assert.ok(textOf(picker).includes('已选 3 / 3 个可安装'), 'selection must be preserved');
  const infoToast = toast();
  assert.ok(infoToast, 'pending/info toast should appear');
  assert.ok(String(infoToast.props.className).split(/\s+/).includes('info'), `expected info toast, got: ${infoToast.props.className}`);
  assert.ok(!String(infoToast.props.className).includes('bad'));
  assert.ok(textOf(infoToast).includes(rejectMessage));
  assert.ok(!textOf(infoToast).includes('同步完成'));
  const applyAgain = findButton('正在安装…');
  assert.ok(applyAgain);
  assert.equal(applyAgain.props.disabled, true, 'apply must be disabled while the host reports running');
  const saveWhileRejected = findButton('正在处理…');
  assert.ok(saveWhileRejected);
  assert.equal(saveWhileRejected.props.disabled, true);
  const pullWhileRejected = findButton('从账号同步');
  assert.ok(pullWhileRejected);
  assert.equal(pullWhileRejected.props.disabled, true);
  assert.ok(footerText().includes('共 2 个插件'), 'report must remain the running report');

  // ------------------------------------------------------- Esc closes sheet
  assert.equal((windowListeners.get('keydown') || new Set()).size, 1, 'sheet should register one Esc listener');
  let prevented = false;
  for (const listener of [...windowListeners.get('keydown')]) {
    listener({ key: 'Escape', preventDefault() { prevented = true; } });
  }
  await waitFor('Esc closes sheet', () => !findClass('dsu-overlay'));
  assert.equal(prevented, true);
  assert.equal((windowListeners.get('keydown') || new Set()).size, 0, 'Esc listener should be removed after closing');

  // ------------------- stale in-flight GET must not overwrite a newer POST
  const checkedReport = makeReport({
    plugins: [ALPHA, BETA, GAMMA, DELTA_BLOCKED],
    accountSync: null,
  });
  state.checkReport = checkedReport;
  state.statusScript = [{ defer: true }];
  pollTimer.fn();
  await sleep(10);
  assert.equal(state.pendingStatus.length, 1, 'poll should have issued a deferred status GET');
  const checkBefore = state.checkCalls;
  clickButton('立即检查');
  await waitFor('check response rendered', () => footerText().includes('共 4 个插件'));
  assert.equal(state.checkCalls, checkBefore + 1);
  const blockedChip = findButton('需升级 DSH');
  assert.ok(blockedChip, 'blocked chip should appear when a plugin requires a newer host');
  assert.ok(textOf(blockedChip).endsWith('1'), `blocked count should be 1, chip: ${textOf(blockedChip)}`);
  // Release the older GET after the check POST already updated the store.
  state.pendingStatus.shift()(makeReport({ plugins: [ALPHA, BETA], accountSync: null }));
  await sleep(30);
  assert.ok(footerText().includes('共 4 个插件'), 'older status response must not overwrite the newer check report');
  assert.ok(findButton('需升级 DSH'), 'blocked chip must survive the stale response');
  assert.equal(state.unexpected.length, 0, `unexpected requests: ${state.unexpected.join(', ')}`);

  // --------------------------- unverified ignore hides its chip and is reversible
  const unknownReport = makeReport({ plugins: [ALPHA, LOCAL_UNKNOWN], accountSync: null });
  state.checkReport = unknownReport;
  clickButton('立即检查');
  await waitFor('unknown chip appears', () => {
    const chip = findButton('未核对');
    return Boolean(chip) && textOf(chip).endsWith('1');
  });
  clickButton('private-local');
  await waitFor('unverified ignore action visible', () => Boolean(findButton('忽略未核对')));
  await clickButton('忽略未核对');
  await waitFor('unknown chip disappears after ignore', () => !findButton('未核对'));
  const ignoredChip = findButton('已忽略');
  assert.ok(ignoredChip, 'ignored chip should appear after ignoring an unverified row');
  assert.ok(textOf(ignoredChip).endsWith('1'), `ignored count should be 1, chip: ${textOf(ignoredChip)}`);
  const unknownItem = findHost((node) => node.props && node.props['data-name'] === 'private-local');
  assert.ok(unknownItem, 'the row must remain visible and recoverable');
  assert.ok(textOf(unknownItem).includes('已忽略'), 'row status should read ignored');
  assert.ok(textOf(unknownItem).includes('已忽略未核对提示'), 'row hint should explain the silenced state');
  assert.ok(findButton('恢复核对'), 'restore action should be offered');
  assert.deepEqual(state.actionCalls.at(-1), { name: 'private-local', action: 'ignore-unverified', version: '1.0.0' });
  assert.deepEqual(state.currentReport.settings.ignoredChecks, ['private-local@1.0.0']);

  await clickButton('恢复核对');
  await waitFor('unknown chip returns after restore', () => {
    const chip = findButton('未核对');
    return Boolean(chip) && textOf(chip).endsWith('1');
  });
  assert.equal(findButton('已忽略'), null, 'ignored chip should disappear when its count reaches zero');
  assert.ok(findButton('忽略未核对'), 'ignore action should return after restore');
  assert.deepEqual(state.actionCalls.at(-1), { name: 'private-local', action: 'restore-unverified', version: '1.0.0' });
  assert.deepEqual(state.currentReport.settings.ignoredChecks, []);
  assert.equal(state.unexpected.length, 0, `unexpected requests: ${state.unexpected.join(', ')}`);

  // ------------------------------------------- locale revision and switching
  locale.switchTo('en');
  await waitFor('English copy', () => textOf(findHost((node) => node.type === 'h1')) === 'Updater');
  assert.ok(findButton('Check now'), 'header button should be translated after locale switch');
  locale.switchTo('ja');
  await sleep(20);
  assert.equal(textOf(findHost((node) => node.type === 'h1')), 'Updater', 'unsupported locale should use English fallback');
  const currentRevision = locale.currentRevision();
  locale.setOverride(Object.freeze({ active: 'zh', locales: ['zh', 'en'], revision: currentRevision - 1 }));
  locale.bump(); // revision increments on the service, but the override snapshot is older
  await sleep(20);
  assert.equal(textOf(findHost((node) => node.type === 'h1')), 'Updater', 'an older snapshot revision must be ignored');
  locale.setOverride(null);
  locale.switchTo('zh');
  await waitFor('Chinese copy restored', () => textOf(findHost((node) => node.type === 'h1')) === '更新器');

  // Same-language dictionary publish must still re-render via revision.
  const zhDictionary = locale.dictionary('zh');
  const originalTitle = zhDictionary['panel.title'];
  zhDictionary['panel.title'] = '更新器·校验';
  locale.bump();
  await waitFor('revision-only refresh', () => textOf(findHost((node) => node.type === 'h1')) === '更新器·校验');
  zhDictionary['panel.title'] = originalTitle;
  locale.bump();
  await waitFor('revision-only refresh restored', () => textOf(findHost((node) => node.type === 'h1')) === '更新器');

  // --------------------------------------------------------------- teardown
  assert.equal(runtimeErrors.length, 0, `runtime errors: ${runtimeErrors.map((error) => error && error.stack || error).join('\n')}`);
  destroyed = true;
  for (const record of [...effectSlots.values()].reverse()) {
    if (typeof record.cleanup === 'function') {
      try {
        record.cleanup();
      } catch (error) {
        runtimeErrors.push(error);
      }
    }
  }
  for (const effect of ctxEffects) {
    if (typeof effect.cleanup === 'function') effect.cleanup();
  }
  assert.ok(pollTimer.cleared, 'poll interval should be cleared on teardown');
  assert.equal(locale.listenerCount(), 0, 'locale listener should be removed on teardown');
  assert.equal(runtimeErrors.length, 0, `teardown errors: ${runtimeErrors.map((error) => error && error.stack || error).join('\n')}`);
  console.log('OK: client audit checks passed (202 running, HTTP 200, stale GET, Esc, locale revision)');
}

main().catch((error) => {
  console.error('FAIL:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
