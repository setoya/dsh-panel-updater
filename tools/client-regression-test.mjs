#!/usr/bin/env node
/**
 * Client regression checks for the 1.2.6 audit findings.
 *
 * client.js is a browser module with closure-private state, so every scenario
 * re-evaluates the shipped bundle with a fresh mini React renderer, fake
 * locale service and scripted fetch controller. Assertions describe the
 * user-visible behaviour required by the audit and deliberately avoid
 * depending on internal store fields or helper names.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientPath = path.resolve(here, '..', 'client.js');
const source = fs.readFileSync(clientPath, 'utf8');
const realSetTimeout = setTimeout;
const realClearTimeout = clearTimeout;
const NOW = Date.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  };
}

function snippet(value, max = 240) {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

// ------------------------------------------------------------- fixtures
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

function makeReport(overrides = {}) {
  return {
    ok: true,
    running: false,
    phase: '',
    installSeq: 1,
    startedAt: NOW - 10_000,
    finishedAt: NOW,
    plugins: [],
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

const LOCAL_UNKNOWN = plugin('private-local', {
  version: '1.0.0',
  from: '1.0.0',
  status: 'current',
  category: 'local',
  source: 'file:C:/private/private-local',
  note: 'not-updatable',
  links: { localPath: 'C:/private/private-local' },
});

const accountPayload = {
  ok: true,
  account: { available: true, signedIn: true, userId: 'regression-user', deviceId: 'regression-device' },
  snapshot: { exists: true, savedAt: NOW - 60_000, count: 3 },
  root: '/tmp/dsh-updater-regression',
  syncedFolder: null,
};

function buildSyncCode(document) {
  return `DSHU0-${Buffer.from(JSON.stringify(document), 'utf8').toString('base64url')}`;
}

// --------------------------------------------------------- fresh harness
function createHarness(options = {}) {
  // ---------------------------------------------------------- mini React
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
    for (let i = 0; i < left.length; i += 1) if (!Object.is(left[i], right[i])) return false;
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

  // ---------------------------------------------------------- tree helpers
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

  const hosts = () => collectHosts(rootOutput);
  const findHost = (predicate) => hosts().find(predicate) || null;
  const findClass = (name) => findHost((node) => String(node.props.className || '').split(/\s+/).includes(name));
  const findButton = (label) => findHost((node) => node.type === 'button' && textOf(node).includes(label));
  const findButtonMatch = (pattern) => findHost((node) => node.type === 'button' && pattern.test(textOf(node)));
  const visibleText = () => textOf(rootOutput);

  function hostClasses(node) {
    return ` ${String(node.props.className || '')} `;
  }

  function toastInfo() {
    const el = findClass('dsu-toast');
    if (!el) return null;
    const cls = hostClasses(el);
    return {
      text: textOf(el),
      tone: cls.includes(' bad ') ? 'bad' : cls.includes(' info ') ? 'info' : 'ok',
    };
  }

  function feedbackText() {
    const parts = [];
    for (const node of hosts()) {
      const cls = hostClasses(node);
      if (
        cls.includes(' dsu-toast ')
        || cls.includes(' dsu-errors ')
        || cls.includes(' dsu-banner ')
        || (cls.includes(' dsu-msg ') && cls.includes(' bad '))
      ) parts.push(textOf(node));
    }
    return [...new Set(parts)].join(' | ');
  }

  function persistentErrorText() {
    const parts = [];
    for (const node of hosts()) {
      const cls = hostClasses(node);
      if (cls.includes(' dsu-errors ') || (cls.includes(' dsu-msg ') && cls.includes(' bad '))) parts.push(textOf(node));
    }
    return [...new Set(parts)].join(' | ');
  }

  function rowByName(name) {
    return findHost((node) => node.props && node.props['data-name'] === name);
  }

  function rowStatusText(name) {
    const row = rowByName(name);
    if (!row) return '';
    const status = collectHosts(row).find((node) => String(node.props.className || '').split(/\s+/).includes('dsu-txt'));
    return status ? textOf(status) : '';
  }

  function rowHealthText(name) {
    const row = rowByName(name);
    if (!row) return '';
    const health = collectHosts(row).find((node) => String(node.props.className || '').split(/\s+/).includes('dsu-health'));
    return health ? textOf(health) : '';
  }

  function rowCheckbox(name) {
    const row = rowByName(name);
    if (!row) return null;
    return collectHosts(row).find((node) => node.type === 'input' && node.props.type === 'checkbox') || null;
  }

  async function fire(node, event = { preventDefault() {}, stopPropagation() {} }) {
    assert.ok(node, 'event node missing');
    assert.equal(typeof node.props.onClick, 'function', 'node has no onClick');
    return node.props.onClick(event);
  }

  async function clickButton(label) {
    const button = findButton(label);
    assert.ok(button, `button not found: ${label}`);
    return fire(button);
  }

  async function clickButtonMatch(pattern) {
    const button = findButtonMatch(pattern);
    assert.ok(button, `button not found matching: ${pattern}; buttons: ${hosts().filter((n) => n.type === 'button').map((n) => snippet(textOf(n), 40)).join(' / ')}`);
    return fire(button);
  }

  async function clickAriaLabel(label) {
    const button = findHost((node) => node.type === 'button' && node.props['aria-label'] === label);
    assert.ok(button, `button with aria-label not found: ${label}`);
    return fire(button);
  }

  async function clickSwitch(index = 0) {
    const switches = hosts().filter((node) => node.type === 'button' && node.props.role === 'switch');
    assert.ok(switches[index], `switch ${index} not found (found ${switches.length})`);
    return fire(switches[index]);
  }

  /** Expand one plugin row by clicking the name button inside that row. */
  async function expandRow(name) {
    const row = rowByName(name);
    assert.ok(row, `row not found: ${name}`);
    const button = collectHosts(row).find((node) => node.type === 'button'
      && String(node.props.className || '').split(/\s+/).includes('dsu-namebtn'));
    assert.ok(button, `row name button missing: ${name}`);
    return fire(button);
  }

  function pickerNode() {
    return findClass('dsu-picker');
  }

  function pickerHeaderText() {
    const pk = pickerNode();
    return pk ? textOf(collectHosts(pk).find((node) => String(node.props.className || '').split(/\s+/).includes('dsu-pk-head')) || pk) : '';
  }

  function pickerCount() {
    const match = /已选\s*(\d+)\s*\/\s*(\d+)\s*个可安装/.exec(pickerHeaderText());
    return match ? { selected: Number(match[1]), available: Number(match[2]) } : null;
  }

  function pickerCheckbox(name) {
    const pk = pickerNode();
    if (!pk) return null;
    const label = collectHosts(pk).find((node) => node.type === 'label' && textOf(node).includes(name));
    if (!label) return null;
    return collectHosts(label).find((node) => node.type === 'input' && node.props.type === 'checkbox') || null;
  }

  function footerText() {
    const info = findClass('dsu-footinfo');
    return info ? textOf(info) : '';
  }

  async function waitFor(label, predicate, timeout = 1500) {
    const start = Date.now();
    for (;;) {
      if (runtimeErrors.length > 0) throw runtimeErrors[0];
      if (predicate()) return;
      if (Date.now() - start > timeout) throw new Error(`waitFor timed out: ${label}`);
      await sleep(5);
    }
  }

  function assertNoRuntimeErrors() {
    assert.equal(runtimeErrors.length, 0, `runtime errors: ${runtimeErrors.map((error) => (error && error.stack) || error).join('\n')}`);
  }

  // ---------------------------------------------------------- fake timers
  const timers = new Set();
  const intervals = new Set();
  function fakeSetTimeout(fn, ms, ...args) {
    const id = realSetTimeout(() => {
      timers.delete(id);
      try {
        fn(...args);
      } catch (error) {
        runtimeErrors.push(error);
      }
    }, ms);
    timers.add(id);
    return id;
  }
  function fakeClearTimeout(id) {
    if (!id) return;
    timers.delete(id);
    realClearTimeout(id);
  }
  function fakeSetInterval(fn, ms) {
    const id = { fn, ms, cleared: false };
    intervals.add(id);
    return id;
  }
  function fakeClearInterval(id) {
    if (!id) return;
    id.cleared = true;
    intervals.delete(id);
  }

  // ------------------------------------------------------------ fake locale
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
      switchTo(next) {
        active = next;
        publish();
      },
      listenerCount() {
        return listeners.size;
      },
    };
  }

  const locale = createLocale('zh');

  // ------------------------------------------------------------ fetch state
  const state = {
    report: options.report ?? null,
    settingsFail: Boolean(options.settingsFail),
    betaSucceeded: false,
    pendingFinalReport: null,
    statusCalls: 0,
    checkCalls: 0,
    actionCalls: [],
    settingsCalls: [],
    retrySourcesCalls: 0,
    saveAccountCalls: 0,
    applyCalls: 0,
    upgradeAllCalls: 0,
    upgradeCancelCalls: 0,
    reloadCalls: 0,
    clipboard: '',
    unexpected: [],
  };

  const handler = (name) => options[name];

  const fetchStub = async (url, init = {}) => {
    const target = String(url).split('?')[0];
    const method = String(init.method || 'GET').toUpperCase();
    if (method === 'GET' && target === 'api/dsh-updater/status') {
      state.statusCalls += 1;
      if (options.statusFail) return options.statusFail(state);
      if (state.pendingFinalReport) {
        const report = state.pendingFinalReport;
        state.pendingFinalReport = null;
        state.report = report;
        return jsonResponse(200, { ok: true, report });
      }
      return jsonResponse(200, { ok: true, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/check') {
      state.checkCalls += 1;
      if (options.checkHandler) return options.checkHandler(state);
      return jsonResponse(200, { ok: true, report: state.report });
    }
    if (method === 'GET' && target === 'api/dsh-updater/account') {
      return jsonResponse(200, options.accountPayload ?? accountPayload);
    }
    if (method === 'POST' && target === 'api/dsh-updater/account/save') {
      state.saveAccountCalls += 1;
      return jsonResponse(200, { ok: true, count: 3, savedAt: NOW });
    }
    if (method === 'GET' && target === 'api/dsh-updater/account/preview') {
      if (options.previewHandler) return options.previewHandler(state);
      return jsonResponse(200, options.previewPayload ?? { ok: true, source: 'account', items: [] });
    }
    if (method === 'POST' && target === 'api/dsh-updater/account/apply') {
      state.applyCalls += 1;
      if (options.applyHandler) return options.applyHandler(state, JSON.parse(String(init.body ?? '{}')));
      return jsonResponse(202, { ok: true, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/action') {
      const body = JSON.parse(String(init.body ?? '{}'));
      state.actionCalls.push(body);
      if (options.actionHandler) return options.actionHandler(body, state);
      return jsonResponse(200, { ok: true, action: { ok: true, name: body.name, action: body.action, status: 'ignored' }, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/settings') {
      const body = JSON.parse(String(init.body ?? '{}'));
      state.settingsCalls.push(body);
      if (options.settingsHandler) return options.settingsHandler(body, state);
      return jsonResponse(200, { ok: true, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/retry-sources') {
      state.retrySourcesCalls += 1;
      if (options.retrySourcesHandler) return options.retrySourcesHandler(state);
      return jsonResponse(202, { ok: true, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/upgrade-all') {
      state.upgradeAllCalls += 1;
      if (options.upgradeAllHandler) return options.upgradeAllHandler(state);
      return jsonResponse(202, { ok: true, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/upgrade-all/cancel') {
      state.upgradeCancelCalls += 1;
      if (options.upgradeCancelHandler) return options.upgradeCancelHandler(state);
      return jsonResponse(202, { ok: true, cancelling: true, report: state.report });
    }
    if (method === 'POST' && target === 'api/dsh-updater/ack') {
      const body = JSON.parse(String(init.body ?? '{}'));
      return jsonResponse(200, { ok: true, report: state.report, action: body.action });
    }
    if (method === 'POST' && target === 'api/dsh-updater/sources') {
      return jsonResponse(200, { ok: true, sources: [], added: [], report: state.report });
    }
    state.unexpected.push(`${method} ${target}`);
    throw new Error(`unexpected fetch: ${method} ${target}`);
  };

  // ------------------------------------------------------- browser objects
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
    location: {
      reload() {
        state.reloadCalls += 1;
      },
    },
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
    querySelectorAll() {
      return [];
    },
    createElement() {
      return { style: {}, dataset: {}, appendChild() {}, remove() {}, setAttribute() {}, click() {} };
    },
    body: { appendChild() {} },
    documentElement: { dataset: {} },
    addEventListener() {},
    removeEventListener() {},
  };
  const navigatorObject = {
    userAgent: 'dsh-client-regression/1.0',
    maxTouchPoints: 0,
    clipboard: {
      async writeText(value) {
        state.clipboard = String(value);
      },
    },
  };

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
    'setTimeout',
    'clearTimeout',
    source,
  );

  loadClient(
    windowObject,
    documentObject,
    navigatorObject,
    fetchStub,
    fakeSetInterval,
    fakeClearInterval,
    () => 0,
    () => ({ color: 'rgb(255, 255, 255)' }),
    console,
    fakeSetTimeout,
    fakeClearTimeout,
  );

  assert.ok(moduleDefinition, 'client module was not registered');
  const pluginDefinition = moduleDefinition.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  assert.equal(typeof pluginDefinition.apply, 'function');

  const ctxEffects = [];
  const ctx = {
    get(name) {
      return name === 'locale' ? locale : undefined;
    },
    effect(fn) {
      const cleanup = fn();
      ctxEffects.push({ cleanup: typeof cleanup === 'function' ? cleanup : undefined });
    },
    slots: {
      inject(name, factory) {
        factory();
      },
      register(meta, component) {
        if (meta.name === 'main' && meta.key === 'updater') UpdaterPage = component;
        return () => {};
      },
    },
  };
  pluginDefinition.apply(ctx);
  assert.ok(UpdaterPage, 'main slot was not registered');

  renderRoot();

  function dispose() {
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
    effectSlots.clear();
    for (const record of ctxEffects) {
      if (record && typeof record.cleanup === 'function') {
        try {
          record.cleanup();
        } catch (error) {
          runtimeErrors.push(error);
        }
      }
    }
    for (const id of timers) realClearTimeout(id);
    timers.clear();
    for (const id of intervals) id.cleared = true;
    intervals.clear();
  }

  function remountPage() {
    for (const record of [...effectSlots.values()].reverse()) {
      if (typeof record.cleanup === 'function') {
        try {
          record.cleanup();
        } catch (error) {
          runtimeErrors.push(error);
        }
      }
    }
    effectSlots.clear();
    instances.clear();
    pendingEffects = [];
    rootOutput = null;
    renderRoot();
  }

  return {
    state,
    locale,
    hosts,
    textOf,
    findHost,
    findClass,
    findButton,
    findButtonMatch,
    clickButton,
    clickButtonMatch,
    clickAriaLabel,
    clickSwitch,
    toastInfo,
    feedbackText,
    persistentErrorText,
    visibleText,
    rowByName,
    rowStatusText,
    rowHealthText,
    rowCheckbox,
    expandRow,
    pickerNode,
    pickerHeaderText,
    pickerCount,
    pickerCheckbox,
    footerText,
    waitFor,
    sleep,
    assertNoRuntimeErrors,
    remountPage,
    dispose,
  };
}

// ------------------------------------------------------------- scenarios
const scenarios = [];
function scenario(name, fn) {
  scenarios.push({ name, fn });
}

/** Click the batch uninstall start button, or confirm it if already armed. */
async function beginUninstall(harness) {
  const alreadyArmed = harness.findButtonMatch(/确认卸载\s*\(\d+\)/);
  if (alreadyArmed) {
    await harness.clickButtonMatch(/确认卸载\s*\(\d+\)/);
    return;
  }
  await harness.clickButtonMatch(/卸载所选\s*\(\d+\)/);
  await harness.waitFor('confirm batch', () => Boolean(harness.findButtonMatch(/确认卸载\s*\(\d+\)/)));
  await harness.clickButtonMatch(/确认卸载\s*\(\d+\)/);
}

async function runActionFailure(mode) {
  const report = makeReport({ plugins: [LOCAL_UNKNOWN] });
  const harness = createHarness({
    report,
    actionHandler: (body, state) => {
      if (mode === 'missing-action') return jsonResponse(200, { ok: true, report: state.report });
      if (mode === 'ok-false') {
        return jsonResponse(200, {
          ok: true,
          action: { ok: false, name: body.name, action: body.action, status: 'failed', error: '模拟操作失败' },
          report: state.report,
        });
      }
      return Promise.reject(new Error('模拟网络错误'));
    },
  });
  try {
    await harness.waitFor('row rendered', () => Boolean(harness.rowByName('private-local')));
    await harness.expandRow('private-local');
    await harness.waitFor('row action visible', () => Boolean(harness.findButton('忽略未核对')));
    await harness.clickButton('忽略未核对');
    await harness.sleep(40);
    const toast = harness.toastInfo();
    assert.ok(!(toast && toast.tone === 'ok'), `[${mode}] 未确认的 POST 结果绝不能弹出绿色成功提示：${toast ? toast.text : '无'}`);
    const feedback = harness.feedbackText();
    assert.ok(feedback.trim().length > 0, `[${mode}] 失败后必须显示可见错误，当前页面没有任何错误反馈`);
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
}

scenario('1a. POST action 响应缺少 action 时不报成功并显示错误', () => runActionFailure('missing-action'));
scenario('1b. POST action 返回 ok=false 时不报成功并显示错误', () => runActionFailure('ok-false'));
scenario('1c. POST action 抛错时不报成功并显示错误', () => runActionFailure('reject'));

scenario('2. uninstallSelected 部分失败精确反馈并保留失败项', async () => {
  const alpha = plugin('alpha');
  const beta = plugin('beta', { version: '2.0.0', from: '2.0.0' });
  const gamma = plugin('gamma');
  const harness = createHarness({
    report: makeReport({ plugins: [alpha, beta, gamma] }),
    actionHandler: (body, state) => {
      if (body.action !== 'uninstall') throw new Error(`unexpected action: ${body.action}`);
      if (body.name === 'beta' && !state.betaSucceeded) {
        return jsonResponse(200, {
          ok: true,
          action: { ok: false, name: 'beta', action: 'uninstall', status: 'failed', error: 'beta 正在使用' },
          report: state.report,
        });
      }
      state.report = { ...state.report, plugins: state.report.plugins.filter((row) => row.name !== body.name) };
      return jsonResponse(200, {
        ok: true,
        action: { ok: true, name: body.name, action: 'uninstall', status: 'uninstalled' },
        report: state.report,
      });
    },
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 3 个插件'));
    await harness.clickAriaLabel('卸载插件');
    await harness.waitFor('pickbar visible', () => Boolean(harness.findClass('dsu-pickbar')));
    for (const name of ['alpha', 'beta']) {
      const box = harness.rowCheckbox(name);
      assert.ok(box, `row checkbox missing: ${name}`);
      await box.props.onChange({ target: { checked: true } });
    }
    await harness.waitFor('two selected', () => /已选 2 个插件/.test(harness.visibleText()));
    await harness.clickButtonMatch(/卸载所选\s*\(2\)/);
    await harness.waitFor('confirm label', () => Boolean(harness.findButtonMatch(/确认卸载\s*\(2\)/)));
    await harness.clickButtonMatch(/确认卸载\s*\(2\)/);
    await harness.waitFor('batch actions finished', () => harness.state.actionCalls.length >= 2 && !harness.visibleText().includes('正在卸载…'), 2500);
    await harness.sleep(40);
    const feedback = harness.feedbackText();
    assert.ok(/失败/.test(feedback), `部分失败必须明确提示失败：${feedback || '无反馈'}`);
    assert.ok(/beta/.test(feedback) || /beta 正在使用/.test(feedback), `部分失败必须指出失败的插件或原因：${feedback}`);
    const toast = harness.toastInfo();
    assert.ok(!(toast && toast.tone === 'ok'), '部分失败不能只显示绿色成功提示');
    const pickbar = harness.findClass('dsu-pickbar');
    assert.ok(pickbar, '失败后应保留批量模式以便重试');
    assert.ok(/已选 1 个插件/.test(harness.textOf(pickbar) || ''), `失败的 beta 应保留选中，当前：${pickbar ? harness.textOf(pickbar) : '无 pickbar'}`);
    const betaBox = harness.rowCheckbox('beta');
    assert.ok(betaBox && betaBox.props.checked === true, '失败的 beta 复选框应保持选中');
    assert.ok(!harness.rowByName('alpha'), '成功的 alpha 应已从列表移除');
    assert.ok(harness.rowByName('beta'), '失败的 beta 应仍在列表');
    assert.ok(harness.rowByName('gamma'), '未选中的 gamma 应仍在列表');

    // Retry the failed item with a successful response.
    harness.state.betaSucceeded = true;
    await beginUninstall(harness);
    await harness.waitFor('retry finished', () => harness.state.actionCalls.length >= 3 && !harness.visibleText().includes('正在卸载…'), 2500);
    await harness.sleep(40);
    const retryToast = harness.toastInfo();
    assert.ok(retryToast && retryToast.tone !== 'bad', `全部成功后应显示成功提示：${retryToast ? retryToast.text : '无'}`);
    assert.ok(!/失败/.test(harness.feedbackText()), `重试成功后不应仍显示失败反馈：${harness.feedbackText()}`);
    const after = harness.findClass('dsu-pickbar');
    assert.ok(!after || /已选 0 个插件/.test(harness.textOf(after)), '全部成功后应退出批量模式或清空选择');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('3a. 源重试失败不弹绿色成功且显示错误', async () => {
  const report = makeReport({
    plugins: [plugin('alpha')],
    sources: [{ url: 'https://example.test/index.json', title: 'Example Index', reachable: false, error: '403 拒绝访问', fetchedAt: NOW - 60_000, entries: 0 }],
  });
  const harness = createHarness({
    report,
    retrySourcesHandler: () => jsonResponse(500, { ok: false, error: '源重试被拒绝' }),
  });
  try {
    await harness.waitFor('header ready', () => Boolean(harness.findButton('插件源')));
    await harness.clickButton('插件源');
    await harness.waitFor('source row retry button', () => Boolean(harness.findButton('重试读取')));
    await harness.clickButton('重试读取');
    await harness.waitFor('retry request sent', () => harness.state.retrySourcesCalls >= 1);
    await harness.sleep(60);
    const toast = harness.toastInfo();
    assert.ok(!(toast && toast.tone === 'ok'), `源重试失败不得显示绿色成功提示：${toast ? toast.text : '无'}`);
    const feedback = harness.feedbackText();
    assert.ok(feedback.includes('源重试被拒绝'), `源重试失败必须显示错误信息：${feedback || '无反馈'}`);
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('3b. 设置保存失败不显示已保存，成功保存后清除旧错误', async () => {
  const harness = createHarness({
    report: makeReport({ plugins: [plugin('alpha')] }),
    settingsFail: true,
    settingsHandler: (patch, state) => {
      if (state.settingsFail) return jsonResponse(500, { ok: false, error: '模拟保存失败' });
      const merged = { ...(state.report.settings || {}), ...patch };
      state.report = { ...state.report, settings: merged };
      return jsonResponse(200, { ok: true, settings: merged, report: state.report });
    },
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 1 个插件'));
    await harness.clickButton('同步与自检');
    await harness.waitFor('settings sheet open', () => Boolean(harness.findClass('dsu-saved')));
    await harness.clickSwitch(0);
    await harness.waitFor('save failure visible', () => harness.visibleText().includes('模拟保存失败'), 2000);
    await harness.waitFor('saving finished', () => {
      const el = harness.findClass('dsu-saved');
      return !el || !harness.textOf(el).includes('保存中');
    });
    await harness.sleep(30);
    const savedFailure = harness.findClass('dsu-saved');
    if (savedFailure) {
      const label = harness.textOf(savedFailure);
      assert.ok(!label.includes('已保存'), `设置保存失败后不能仍显示“${label}”`);
    }
    const failureToast = harness.toastInfo();
    assert.ok(!(failureToast && failureToast.tone === 'ok'), '设置保存失败不能弹绿色成功提示');

    // Retry with a successful response: the old error must be cleared.
    harness.state.settingsFail = false;
    await harness.clickSwitch(0);
    await harness.waitFor('second save requested', () => harness.state.settingsCalls.length >= 2, 2000);
    await harness.waitFor('second save finished', () => {
      const el = harness.findClass('dsu-saved');
      if (!el) return true;
      const label = harness.textOf(el);
      return !/保存中/.test(label) && !/保存失败|未保存/.test(label);
    }, 2500);
    await harness.sleep(30);
    const savedSuccess = harness.findClass('dsu-saved');
    if (savedSuccess) {
      assert.match(harness.textOf(savedSuccess), /已保存|保存成功/, `保存成功后状态应恢复为已保存：${harness.textOf(savedSuccess)}`);
    }
    const persistent = harness.persistentErrorText();
    assert.ok(!persistent.includes('模拟保存失败'), `重新保存成功后应清除旧错误；错误区域：${persistent}`);
    assert.ok(harness.state.settingsCalls.length >= 2, '两次开关切换都应触发保存请求');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('4. readStatus GET 失败不自动 POST check', async () => {
  const checkedReport = makeReport({ plugins: [plugin('alpha'), plugin('beta')] });
  const harness = createHarness({
    report: null,
    statusFail: () => jsonResponse(500, { ok: false, error: '状态读取失败测试' }),
    checkHandler: (state) => {
      state.report = checkedReport;
      return jsonResponse(200, { ok: true, report: checkedReport });
    },
  });
  try {
    await harness.waitFor('status error visible', () => harness.visibleText().includes('状态读取失败测试'), 2500);
    await harness.sleep(80);
    assert.equal(harness.state.checkCalls, 0, '状态 GET 失败后不得自动发起 POST check');
    assert.ok(!harness.visibleText().includes('共 2 个插件'), '失败后不应出现检查结果');
    await harness.clickButton('立即检查');
    await harness.waitFor('manual check sent', () => harness.state.checkCalls === 1);
    await harness.waitFor('manual check rendered', () => harness.visibleText().includes('共 2 个插件'), 2000);
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('5a. 同步码预选可勾选并与“全选可安装”一致（portable+local）', async () => {
  const code = buildSyncCode({
    format: 'dsh-updater/sync',
    version: 2,
    exportedAt: NOW,
    plugins: [
      { name: 'alpha', version: '1.0.0', spec: 'alpha@1.0.0', remote: null, platform: null },
      { name: 'delta', version: '2.0.0', spec: 'file:C:/private/delta', remote: null, platform: null },
      { name: 'epsilon', version: '5.0.0', spec: 'file:C:/private/epsilon', remote: { spec: 'epsilon@5.0.0', kind: 'registry' }, platform: null },
      { name: 'gamma', version: '3.0.0', spec: 'gamma@3.0.0', remote: { spec: 'gamma@3.0.0' }, platform: null },
    ],
  });
  const harness = createHarness({ report: makeReport({ plugins: [plugin('gamma', { version: '3.0.0' })] }) });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 1 个插件'));
    await harness.clickButton('同步与自检');
    await harness.waitFor('settings sheet', () => Boolean(harness.findClass('dsu-sheet')));
    await harness.clickButton('导入同步码');
    await harness.waitFor('import textarea', () => Boolean(harness.hosts().find((node) => node.type === 'textarea')));
    const textarea = harness.hosts().find((node) => node.type === 'textarea');
    await textarea.props.onChange({ target: { value: code } });
    await harness.sleep(10);
    await harness.clickButton('解析并预览');
    await harness.waitFor('picker visible', () => Boolean(harness.pickerNode()), 2500);
    await harness.sleep(20);
    const counts = harness.pickerCount();
    assert.ok(counts, `同步码预览未显示“已选 N / M 个可安装”：${harness.pickerHeaderText()}`);
    assert.equal(counts.selected, 2, `同步码应预选 alpha 与 portable+local 的 epsilon：${harness.pickerHeaderText()}`);
    assert.equal(counts.available, 2, `同步码可安装集合应包含 portable+local 项：${harness.pickerHeaderText()}`);
    const epsilon = harness.pickerCheckbox('epsilon');
    assert.ok(epsilon, '同步码预览应包含 epsilon');
    assert.equal(epsilon.props.checked, true, 'portable+local 的 epsilon 应被预选');
    assert.equal(epsilon.props.disabled, false, 'portable+local 的 epsilon 应可勾选');
    const delta = harness.pickerCheckbox('delta');
    assert.ok(delta && delta.props.disabled === true && delta.props.checked === false, '没有远程源的本地插件应不可选');
    await harness.clickButtonMatch(/取消全选/);
    await harness.waitFor('selection cleared', () => {
      const current = harness.pickerCount();
      return Boolean(current) && current.selected === 0 && current.available === 2;
    });
    await harness.clickButtonMatch(/全选可安装/);
    await harness.waitFor('selection restored', () => {
      const current = harness.pickerCount();
      return Boolean(current) && current.selected === 2 && current.available === 2;
    });
    assert.equal(harness.pickerCheckbox('epsilon').props.checked, true, '“全选可安装”必须包含 portable+local 项');
    assert.equal(harness.pickerCheckbox('alpha').props.checked, true, '“全选可安装”必须包含普通可安装项');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('5b. 账号快照预选可勾选并与“全选可安装”一致（portable+local）', async () => {
  const items = [
    { name: 'alpha', version: '1.0.0', compatible: true, installed: false, local: false, portable: true, installSpec: 'alpha@1.0.0', spec: 'alpha@1.0.0', displaySpec: 'alpha@1.0.0', kind: 'registry' },
    { name: 'beta', version: '2.0.0', compatible: true, installed: false, local: false, portable: true, installSpec: 'beta@2.0.0', spec: 'beta@2.0.0', displaySpec: 'beta@2.0.0', kind: 'registry' },
    { name: 'gamma', version: '3.0.0', compatible: true, installed: true, local: false, portable: true, installSpec: 'gamma@3.0.0', spec: 'gamma@3.0.0', displaySpec: 'gamma@3.0.0', kind: 'registry' },
    { name: 'epsilon', version: '5.0.0', compatible: true, installed: false, local: true, portable: true, installSpec: 'epsilon@5.0.0', spec: 'file:C:/private/epsilon', displaySpec: 'epsilon@5.0.0', kind: 'registry' },
    { name: 'zeta', version: '6.0.0', compatible: true, installed: false, local: false, portable: false, installSpec: '', spec: 'zeta@6.0.0', displaySpec: 'zeta@6.0.0', kind: 'registry' },
  ];
  const harness = createHarness({
    report: makeReport({ plugins: [plugin('alpha')] }),
    previewPayload: { ok: true, source: 'account', items },
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 1 个插件'));
    await harness.clickButton('同步与自检');
    await harness.waitFor('settings sheet', () => Boolean(harness.findClass('dsu-sheet')));
    await harness.clickButton('账号快照');
    await harness.waitFor('account pull button', () => Boolean(harness.findButtonMatch(/从账号同步|拉取/)));
    await harness.clickButtonMatch(/从账号同步/);
    await harness.waitFor('picker visible', () => Boolean(harness.pickerNode()), 2500);
    await harness.sleep(20);
    const counts = harness.pickerCount();
    assert.ok(counts, `账号预览未显示“已选 N / M 个可安装”：${harness.pickerHeaderText()}`);
    assert.equal(counts.selected, 3, `账号预览应预选 alpha、beta 与 portable+local 的 epsilon：${harness.pickerHeaderText()}`);
    assert.equal(counts.available, 3, `账号预览可安装集合应包含 portable+local 项：${harness.pickerHeaderText()}`);
    const epsilon = harness.pickerCheckbox('epsilon');
    assert.ok(epsilon, '账号预览应包含 epsilon');
    assert.equal(epsilon.props.checked, true, 'portable+local 的 epsilon 应被预选');
    assert.equal(epsilon.props.disabled, false, 'portable+local 的 epsilon 应可勾选');
    const gamma = harness.pickerCheckbox('gamma');
    assert.ok(gamma && gamma.props.disabled === true, '已安装的 gamma 应不可选');
    const zeta = harness.pickerCheckbox('zeta');
    assert.ok(zeta && zeta.props.disabled === true, '不可移植的 zeta 应不可选');
    await harness.clickButtonMatch(/取消全选/);
    await harness.waitFor('selection cleared', () => {
      const current = harness.pickerCount();
      return Boolean(current) && current.selected === 0 && current.available === 3;
    });
    await harness.clickButtonMatch(/全选可安装/);
    await harness.waitFor('selection restored', () => {
      const current = harness.pickerCount();
      return Boolean(current) && current.selected === 3 && current.available === 3;
    });
    assert.equal(harness.pickerCheckbox('epsilon').props.checked, true, '“全选可安装”必须包含 portable+local 项');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('6. 筛选隐藏已选项的作用域提示、失败保留与重新挂载清空选择', async () => {
  const alpha = plugin('alpha');
  const beta = plugin('beta', { version: '2.0.0', from: '2.0.0', status: 'failed' });
  const gamma = plugin('gamma');
  const harness = createHarness({
    report: makeReport({ plugins: [alpha, beta, gamma] }),
    actionHandler: (body, state) => {
      if (body.action !== 'uninstall') throw new Error(`unexpected action: ${body.action}`);
      if (body.name === 'beta') {
        return jsonResponse(200, {
          ok: true,
          action: { ok: false, name: 'beta', action: 'uninstall', status: 'failed', error: 'beta 正在使用' },
          report: state.report,
        });
      }
      state.report = { ...state.report, plugins: state.report.plugins.filter((row) => row.name !== body.name) };
      return jsonResponse(200, {
        ok: true,
        action: { ok: true, name: body.name, action: 'uninstall', status: 'uninstalled' },
        report: state.report,
      });
    },
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 3 个插件'));
    await harness.clickAriaLabel('卸载插件');
    await harness.waitFor('pickbar visible', () => Boolean(harness.findClass('dsu-pickbar')));
    for (const name of ['alpha', 'beta']) {
      const box = harness.rowCheckbox(name);
      assert.ok(box, `row checkbox missing: ${name}`);
      await box.props.onChange({ target: { checked: true } });
    }
    await harness.waitFor('two selected', () => /已选 2 个插件/.test(harness.visibleText()));
    await harness.clickButton('有问题');
    await harness.waitFor('problem filter applied', () => !harness.rowByName('alpha') && Boolean(harness.rowByName('beta')));
    await harness.sleep(20);
    const pickbar = harness.findClass('dsu-pickbar');
    const pickbarText = pickbar ? harness.textOf(pickbar) : '';
    const pageText = harness.visibleText();
    const scopeHint = /筛选外|隐藏|不可见|不在当前|未显示|另有\s*1/.test(pageText);
    const narrowed = /已选 1 个插件/.test(pickbarText);
    assert.ok(scopeHint || narrowed, `筛选隐藏了已选的 alpha 时，界面必须提示批量作用域或收窄到可见项；当前 pickbar=${snippet(pickbarText)}`);

    await beginUninstall(harness);
    await harness.waitFor('batch settled', () => harness.state.actionCalls.length >= 1 && !harness.visibleText().includes('正在卸载…'), 2500);
    await harness.sleep(40);
    const feedback = harness.feedbackText();
    assert.ok(/失败/.test(feedback), `筛选视图下的批量卸载失败必须精确提示：${feedback || '无反馈'}`);
    assert.ok(/beta/.test(feedback) || /beta 正在使用/.test(feedback), `失败反馈应指出失败的插件：${feedback}`);
    const toast = harness.toastInfo();
    assert.ok(!(toast && toast.tone === 'ok'), '存在失败项时不能只显示绿色成功提示');
    const betaBox = harness.rowCheckbox('beta');
    assert.ok(betaBox && betaBox.props.checked === true, '失败的 beta 应保留选中');

    // Remount the page: a fresh mount must not inherit the previous selection.
    harness.remountPage();
    await harness.waitFor('remounted list', () => harness.visibleText().includes('beta') && Boolean(harness.findClass('dsu-footinfo')), 2500);
    await harness.sleep(30);
    const pickbarAfter = harness.findClass('dsu-pickbar');
    if (pickbarAfter) {
      assert.match(harness.textOf(pickbarAfter), /已选 0 个插件/, `重新挂载后批量选择应清空：${snapshot(harness.textOf(pickbarAfter))}`);
      const checked = harness.hosts().filter((node) => node.type === 'input' && node.props.type === 'checkbox' && node.props.checked === true);
      assert.equal(checked.length, 0, '重新挂载后不应保留已选复选框');
    } else {
      await harness.clickAriaLabel('卸载插件');
      await harness.waitFor('pickbar after re-enter', () => Boolean(harness.findClass('dsu-pickbar')));
      assert.match(harness.textOf(harness.findClass('dsu-pickbar')), /已选 0 个插件/, '重新进入批量模式时不应带回旧选择');
    }
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

function snapshot(value, max = 200) {
  return snippet(value, max);
}

scenario('7a. 一键升级存在失败项时有失败反馈', async () => {
  const alpha = plugin('alpha', { version: '1.0.0', from: '1.0.0', to: '1.1.0', status: 'current' });
  const beta = plugin('beta', { version: '2.0.0', from: '2.0.0', to: '2.2.0', status: 'current' });
  const initial = makeReport({ plugins: [alpha, beta] });
  const runningReport = {
    ...initial,
    upgradeAll: { running: true, startedAt: NOW, finishedAt: 0, total: 2, processed: 0, items: [], error: null, cancelRequested: false, cancelled: false },
  };
  const finalReport = {
    ...initial,
    installSeq: initial.installSeq + 1,
    plugins: [
      { ...alpha, version: '1.1.0', from: '1.1.0', to: '1.1.0', status: 'updated' },
      { ...beta, status: 'failed', note: 'recovery-needed' },
    ],
    upgradeAll: {
      running: false,
      startedAt: NOW,
      finishedAt: NOW,
      total: 2,
      processed: 2,
      items: [
        { name: 'alpha', from: '1.0.0', to: '1.1.0', status: 'updated' },
        { name: 'beta', from: '2.0.0', to: '2.2.0', status: 'failed', reason: 'registry 超时' },
      ],
      error: null,
      cancelRequested: false,
      cancelled: false,
    },
  };
  const harness = createHarness({
    report: initial,
    upgradeAllHandler: (state) => {
      state.report = runningReport;
      state.pendingFinalReport = finalReport;
      return jsonResponse(202, { ok: true, report: runningReport });
    },
  });
  try {
    await harness.waitFor('list ready', () => harness.visibleText().includes('共 2 个插件'));
    await harness.clickButtonMatch(/一键升级\s*[（(]\s*2\s*[)）]/);
    await harness.waitFor('batch started', () => harness.state.upgradeAllCalls === 1);
    await harness.waitFor('batch finished', () => !harness.visibleText().includes('正在逐个升级插件') && !harness.visibleText().includes('正在升级…'), 4000);
    await harness.sleep(40);
    const feedback = harness.feedbackText();
    assert.ok(/失败/.test(feedback), `批量升级有失败项时必须给出失败反馈：${feedback || '无反馈'}`);
    assert.ok(/beta|超时|registry|1\s*个/.test(feedback), `失败反馈应标明失败插件或数量：${feedback}`);
    const toast = harness.toastInfo();
    assert.ok(!(toast && toast.tone === 'ok' && !/失败/.test(toast.text)), '失败批次不能只弹绿色成功提示');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('7b. 取消批量升级有结果反馈', async () => {
  const alpha = plugin('alpha', { version: '1.0.0', from: '1.0.0', to: '1.1.0', status: 'current' });
  const beta = plugin('beta', { version: '2.0.0', from: '2.0.0', to: '2.2.0', status: 'current' });
  const running = makeReport({
    plugins: [alpha, beta],
    upgradeAll: {
      running: true,
      startedAt: NOW - 2000,
      finishedAt: 0,
      total: 2,
      processed: 1,
      items: [{ name: 'alpha', from: '1.0.0', to: '1.1.0', status: 'updated' }],
      error: null,
      cancelRequested: false,
      cancelled: false,
    },
  });
  const cancelled = makeReport({
    plugins: [
      { ...alpha, version: '1.1.0', from: '1.1.0', to: '1.1.0', status: 'updated' },
      beta,
    ],
    installSeq: 2,
    upgradeAll: {
      running: false,
      startedAt: NOW - 2000,
      finishedAt: NOW,
      total: 2,
      processed: 1,
      items: [{ name: 'alpha', from: '1.0.0', to: '1.1.0', status: 'updated' }],
      error: null,
      cancelRequested: true,
      cancelled: true,
    },
  });
  const harness = createHarness({
    report: running,
    upgradeCancelHandler: (state) => {
      state.report = cancelled;
      return jsonResponse(202, { ok: true, cancelling: true, report: cancelled });
    },
  });
  try {
    await harness.waitFor('taskbar visible', () => harness.visibleText().includes('正在逐个升级插件'));
    await harness.clickButton('停止后续');
    await harness.waitFor('cancel sent', () => harness.state.upgradeCancelCalls === 1);
    await harness.waitFor('taskbar gone', () => !harness.visibleText().includes('正在逐个升级插件') && !harness.visibleText().includes('正在停止批量升级'), 2500);
    await harness.sleep(40);
    const feedback = harness.feedbackText();
    assert.ok(/(取消|停止)/.test(feedback), `取消批量升级后必须有明确反馈：${feedback || '无反馈'}`);
    const toast = harness.toastInfo();
    assert.ok(!(toast && toast.tone === 'ok' && !/(取消|停止|失败)/.test(toast.text)), '取消后不能只弹绿色成功提示');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('8. 未知翻译键与 blocked 不裸显 key', async () => {
  const delta = plugin('delta', {
    version: '4.0.0',
    from: '4.0.0',
    status: 'skipped',
    note: 'incompatible-host',
    requiresHost: '>=9.0.0',
    hostVersion: '1.2.2',
  });
  const omega = plugin('omega', { version: '6.0.0', from: '6.0.0', status: 'weird-status' });
  const harness = createHarness({
    report: makeReport({
      plugins: [delta, omega],
      errors: [{ key: 'err-1', stage: 'brand-new-stage', target: 'owner/repo', message: '测试错误信息', severity: 'error', ignored: false }],
    }),
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 2 个插件'));
    await harness.sleep(30);
    const deltaText = harness.rowStatusText('delta');
    assert.ok(deltaText && deltaText.length > 0, 'blocked 行应显示状态文字');
    assert.ok(!/status\./i.test(deltaText) && !/^blocked$/i.test(deltaText), `blocked 状态不能裸显 key：${deltaText}`);
    const omegaText = harness.rowStatusText('omega');
    assert.ok(omegaText && omegaText.length > 0, '未知状态行应显示状态文字');
    assert.ok(!/status\./i.test(omegaText), `未知状态不能裸显 status 前缀 key：${omegaText}`);
    const visible = harness.visibleText();
    assert.ok(!/stage\./.test(visible), `未知 stage 不能裸显 translate key：${snippet(visible, 400)}`);
    assert.match(visible, /owner\/repo/, '错误行仍应显示目标');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('9. 未启用插件显示“未启用”，不再永久显示“加载中”', async () => {
  const disabled = plugin('disabled-runtime', {
    enabled: false,
    runtime: {
      total: 1,
      failed: 0,
      rows: [{ entryId: null, moduleName: 'disabled-runtime', phase: null, enabled: null, diagnostic: null }],
    },
  });
  const pending = plugin('pending-runtime', {
    enabled: true,
    runtime: {
      total: 1,
      failed: 0,
      rows: [{ entryId: null, moduleName: 'pending-runtime', phase: null, enabled: null, diagnostic: null }],
    },
  });
  const harness = createHarness({ report: makeReport({ plugins: [disabled, pending] }) });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 2 个插件'));
    assert.equal(harness.rowHealthText('disabled-runtime'), '未启用');
    assert.match(harness.rowHealthText('pending-runtime'), /加载中/);
    await harness.expandRow('disabled-runtime');
    const detail = harness.visibleText();
    assert.match(detail, /插件未启用/);
    assert.ok(!/加载中/.test(harness.textOf(harness.rowByName('disabled-runtime'))), '未启用插件的详情不应继续显示加载中');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('10. 旧检查响应不得回滚已保存的新设置', async () => {
  const staleReport = makeReport({
    plugins: [],
    installSeq: 2,
    settings: { autoCheck: true, intervalMinutes: 120, checkOnStartup: true, autoUpdate: true, ignoredChecks: [] },
  });
  let releaseCheck = null;
  let pendingCheck = false;
  const harness = createHarness({
    report: makeReport({ plugins: [plugin('alpha')] }),
    checkHandler: () => {
      pendingCheck = true;
      return new Promise((resolve) => {
        releaseCheck = () => resolve(jsonResponse(200, { ok: true, report: staleReport }));
      });
    },
    settingsHandler: (patch, state) => {
      const merged = { ...(state.report.settings || {}), ...patch };
      state.report = { ...state.report, settings: merged };
      return jsonResponse(200, { ok: true, settings: merged, report: state.report });
    },
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 1 个插件'));
    const switches = () => harness.hosts().filter((node) => node.type === 'button' && node.props.role === 'switch');
    await harness.clickButton('立即检查');
    await harness.waitFor('check pending', () => pendingCheck && !harness.findButton('立即检查'), 2000);
    await harness.clickButton('同步与自检');
    await harness.waitFor('settings sheet open', () => Boolean(harness.findClass('dsu-saved')));
    await harness.clickSwitch(2);
    await harness.waitFor('settings saved', () => {
      const el = harness.findClass('dsu-saved');
      return Boolean(el) && /已保存/.test(harness.textOf(el));
    }, 2000);
    assert.equal(harness.state.settingsCalls.length, 1, '应保存一次设置');
    assert.equal(switches()[2].props['aria-checked'], false, '自动更新开关应先回到关闭状态');
    releaseCheck();
    await harness.waitFor('check finished', () => Boolean(harness.findButton('立即检查')), 2500);
    await harness.sleep(30);
    assert.equal(switches()[2].props['aria-checked'], false, '旧检查响应不能把自动更新开关改回开启');
    const saved = harness.findClass('dsu-saved');
    assert.ok(saved && /已保存/.test(harness.textOf(saved)),
      `旧检查返回后设置应仍为已保存：${saved ? harness.textOf(saved) : '无'}`);
    assert.ok(harness.rowByName('alpha'), '旧检查的插件列表也不能覆盖当前报告');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('11. 旧检查失败响应不得覆盖新设置', async () => {
  let releaseCheck = null;
  let pendingCheck = false;
  const harness = createHarness({
    report: makeReport({ plugins: [plugin('alpha')] }),
    checkHandler: () => {
      pendingCheck = true;
      return new Promise((resolve) => {
        releaseCheck = () => resolve(jsonResponse(500, { ok: false, error: '旧检查失败' }));
      });
    },
    settingsHandler: (patch, state) => {
      const merged = { ...(state.report.settings || {}), ...patch };
      state.report = { ...state.report, settings: merged };
      return jsonResponse(200, { ok: true, settings: merged, report: state.report });
    },
  });
  try {
    await harness.waitFor('list ready', () => harness.footerText().includes('共 1 个插件'));
    const switches = () => harness.hosts().filter((node) => node.type === 'button' && node.props.role === 'switch');
    await harness.clickButton('立即检查');
    await harness.waitFor('check pending', () => pendingCheck && !harness.findButton('立即检查'), 2000);
    await harness.clickButton('同步与自检');
    await harness.waitFor('settings sheet open', () => Boolean(harness.findClass('dsu-saved')));
    await harness.clickSwitch(0);
    await harness.waitFor('settings saved', () => {
      const el = harness.findClass('dsu-saved');
      return Boolean(el) && /已保存/.test(harness.textOf(el));
    }, 2000);
    assert.equal(switches()[0].props['aria-checked'], false, '自动检查开关应先回到关闭状态');
    releaseCheck();
    await harness.waitFor('check finished', () => Boolean(harness.findButton('立即检查')), 2500);
    await harness.sleep(30);
    assert.ok(!harness.persistentErrorText().includes('旧检查失败'), '旧检查的错误不能出现在当前页面');
    assert.equal(switches()[0].props['aria-checked'], false, '旧检查失败响应不能把自动检查开关改回开启');
    const saved = harness.findClass('dsu-saved');
    assert.ok(saved && /已保存/.test(harness.textOf(saved)),
      `旧检查失败返回后设置应仍为已保存：${saved ? harness.textOf(saved) : '无'}`);
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('12. 旧 action 响应不得覆盖新设置与新报告', async () => {
  const staleReport = makeReport({
    plugins: [],
    installSeq: 2,
    settings: { autoCheck: true, intervalMinutes: 120, checkOnStartup: true, autoUpdate: true, ignoredChecks: [] },
  });
  let releaseAction = null;
  let pendingAction = false;
  const harness = createHarness({
    report: makeReport({ plugins: [LOCAL_UNKNOWN] }),
    actionHandler: () => {
      pendingAction = true;
      return new Promise((resolve) => {
        releaseAction = () => resolve(jsonResponse(200, {
          ok: true,
          action: { ok: true, name: 'private-local', action: 'ignore-unverified', status: 'ignored' },
          report: staleReport,
        }));
      });
    },
    settingsHandler: (patch, state) => {
      const merged = { ...(state.report.settings || {}), ...patch };
      state.report = { ...state.report, settings: merged };
      return jsonResponse(200, { ok: true, settings: merged, report: state.report });
    },
  });
  try {
    await harness.waitFor('row rendered', () => Boolean(harness.rowByName('private-local')));
    await harness.expandRow('private-local');
    await harness.waitFor('row action visible', () => Boolean(harness.findButton('忽略未核对')));
    const pendingRowAction = harness.clickButton('忽略未核对');
    await harness.waitFor('action pending', () => pendingAction && Boolean(harness.findButton('正在忽略…')), 2000);
    await harness.clickButton('同步与自检');
    await harness.waitFor('settings sheet open', () => Boolean(harness.findClass('dsu-saved')));
    await harness.clickSwitch(2);
    await harness.waitFor('settings saved', () => {
      const el = harness.findClass('dsu-saved');
      return Boolean(el) && /已保存/.test(harness.textOf(el));
    }, 2000);
    const switches = () => harness.hosts().filter((node) => node.type === 'button' && node.props.role === 'switch');
    assert.equal(switches()[2].props['aria-checked'], false, '自动更新开关应先回到关闭状态');
    releaseAction();
    await pendingRowAction;
    await harness.waitFor('action finished', () => Boolean(harness.findButton('忽略未核对')), 2500);
    await harness.sleep(30);
    assert.equal(switches()[2].props['aria-checked'], false, '旧 action 响应不能把自动更新开关改回开启');
    assert.ok(harness.rowByName('private-local'), '旧 action 的报告不能覆盖当前插件列表');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('13. 同版本不完整安装可直接重新安装、回滚或重新检查', async () => {
  const broken = plugin('broken-payload', {
    version: '1.0.0',
    from: '1.0.0',
    to: '1.0.0',
    status: 'failed',
    note: 'install-incomplete',
    rollback: { from: '0.9.0', to: '1.0.0' },
    selfUpdateable: false,
  });
  const report = makeReport({
    plugins: [broken],
    runtime: { capabilities: { pluginManager: { methods: { installBundle: true, removeBundle: true, updateBundle: true } } } },
  });
  const harness = createHarness({
    report,
    actionHandler: (body, state) => {
      if (body.action !== 'upgrade') throw new Error(`unexpected action: ${body.action}`);
      const current = { ...broken, status: 'current', from: '1.0.0', to: '1.0.0', note: '' };
      state.report = { ...state.report, plugins: [current] };
      return jsonResponse(200, {
        ok: true,
        action: {
          ok: true,
          name: body.name,
          action: 'upgrade',
          status: 'reinstalled',
          from: '1.0.0',
          to: '1.0.0',
          application: 'applied',
        },
        report: state.report,
      });
    },
  });
  try {
    await harness.waitFor('incomplete row rendered', () => Boolean(harness.rowByName('broken-payload')));
    assert.equal(harness.rowStatusText('broken-payload'), '安装不完整');
    await harness.expandRow('broken-payload');
    await harness.waitFor('reinstall action visible', () => Boolean(harness.findButton('重新安装 1.0.0')));
    assert.ok(harness.findButton('回滚旧版'), '不完整安装同时有旧版恢复数据时必须提供回滚入口');
    assert.ok(harness.findButton('重新检查'), '不完整安装必须能直接重新检查状态');
    assert.equal(harness.findButton('升级到此版本'), null, '不完整安装不能被当作普通升级处理');

    await harness.clickButton('重新安装 1.0.0');
    assert.equal(harness.state.actionCalls.length, 1);
    assert.deepEqual(
      { name: harness.state.actionCalls[0].name, action: harness.state.actionCalls[0].action },
      { name: 'broken-payload', action: 'upgrade' },
      '重新安装应复用 upgrade 动作，由 Host 对同一版本执行真实重装',
    );
    await harness.waitFor('reinstall feedback', () => {
      const toast = harness.toastInfo();
      return Boolean(toast && toast.tone === 'ok' && toast.text.includes('已重新安装 broken-payload@1.0.0'));
    });
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('14. 未确认更新提供重新检查与回滚旧版，不冒充成功', async () => {
  const pending = plugin('pending-update', {
    version: '1.0.0',
    from: '1.0.0',
    to: '1.1.0',
    status: 'failed',
    note: 'update-failed-preserved',
    rollback: { from: '1.0.0', to: '1.1.0' },
    selfUpdateable: false,
  });
  const report = makeReport({ plugins: [pending] });
  const harness = createHarness({
    report,
    actionHandler: (body, state) => {
      if (body.action !== 'rollback') throw new Error(`unexpected action: ${body.action}`);
      return jsonResponse(200, {
        ok: true,
        action: { ok: true, name: body.name, action: 'rollback', status: 'rolled-back', from: '1.1.0', to: '1.0.0' },
        report: state.report,
      });
    },
    checkHandler: (state) => {
      state.report = { ...state.report, finishedAt: NOW + 1 };
      return jsonResponse(200, { ok: true, report: state.report });
    },
  });
  try {
    await harness.waitFor('unconfirmed row rendered', () => Boolean(harness.rowByName('pending-update')));
    assert.equal(harness.rowStatusText('pending-update'), '未确认');
    await harness.expandRow('pending-update');
    await harness.waitFor('unconfirmed actions visible', () => Boolean(harness.findButton('回滚旧版')));
    assert.ok(harness.findButton('重新检查'), '未确认结果必须能直接重新读取状态，而不是只显示错误文本');
    assert.equal(harness.findButton('升级到此版本'), null, '未确认更新不能再次显示普通升级入口');
    assert.equal(harness.findButton('重新安装 1.1.0'), null, '未确认更新尚未证明下载损坏，不应冒充不完整安装');

    await harness.clickButton('回滚旧版');
    assert.equal(harness.state.actionCalls.length, 1);
    assert.deepEqual(
      { name: harness.state.actionCalls[0].name, action: harness.state.actionCalls[0].action, version: harness.state.actionCalls[0].version },
      { name: 'pending-update', action: 'rollback', version: '1.0.0' },
    );
    await harness.waitFor('rollback feedback', () => {
      const toast = harness.toastInfo();
      return Boolean(toast && toast.tone === 'ok' && toast.text.includes('已将 pending-update 回滚到 1.0.0'));
    });
    await harness.clickButton('重新检查');
    await harness.waitFor('recheck dispatched', () => harness.state.checkCalls === 1);
    assert.equal(harness.rowStatusText('pending-update'), '未确认');
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

scenario('15. 每个插件行有独立启停开关且不重复进入详情操作区', async () => {
  const enabledPlugin = plugin('enabled-plugin', { enabled: true });
  const disabledPlugin = plugin('disabled-plugin', {
    enabled: false,
    runtime: {
      total: 1,
      failed: 0,
      rows: [{ entryId: null, moduleName: 'disabled-plugin', phase: null, enabled: null, diagnostic: null }],
    },
  });
  const report = makeReport({ plugins: [enabledPlugin, disabledPlugin] });
  const harness = createHarness({
    report,
    actionHandler: (body, state) => {
      assert.equal(body.action, 'set-enabled');
      const enabled = body.enabled === true;
      state.report = {
        ...state.report,
        plugins: state.report.plugins.map((item) => (item.name === body.name ? {
          ...item,
          enabled,
          runtime: enabled
            ? { total: 1, failed: 0, rows: [{ entryId: item.name, moduleName: item.name, phase: 'active', enabled: true, diagnostic: null }] }
            : { total: 1, failed: 0, rows: [{ entryId: null, moduleName: item.name, phase: null, enabled: null, diagnostic: null }] },
        } : item)),
      };
      return jsonResponse(200, {
        ok: true,
        action: {
          ok: true,
          name: body.name,
          action: 'set-enabled',
          status: enabled ? 'enabled' : 'disabled',
          application: 'applied',
          enabled,
        },
        report: state.report,
      });
    },
  });
  try {
    await harness.waitFor('both plugin rows rendered', () => Boolean(harness.rowByName('enabled-plugin') && harness.rowByName('disabled-plugin')));
    const header = harness.hosts().find((node) => String(node.props?.className || '').split(/\s+/).includes('dsu-th')
      && String(node.props?.className || '').split(/\s+/).includes('power'));
    assert.ok(header, '表格应包含独立的“开关”表头');
    assert.equal(harness.textOf(header), '开关');
    const powerButtons = () => harness.hosts().filter((node) => node.type === 'button'
      && String(node.props?.className || '').split(/\s+/).includes('dsu-power'));
    assert.equal(powerButtons().length, 2, '每个插件行应各有一个开关，不依赖展开详情');
    assert.equal(powerButtons().find((node) => node.props['aria-label'] === '关闭 enabled-plugin')?.props['aria-pressed'], true);
    assert.equal(powerButtons().find((node) => node.props['aria-label'] === '启用 disabled-plugin')?.props['aria-pressed'], false);

    await harness.expandRow('enabled-plugin');
    assert.equal(powerButtons().length, 2, '展开详情后开关不应重复出现在详情操作区');
    assert.equal(harness.rowHealthText('enabled-plugin'), '1 个扩展正常');

    await harness.clickAriaLabel('关闭 enabled-plugin');
    await harness.waitFor('enabled plugin toggles off', () => powerButtons().some((node) => node.props['aria-label'] === '启用 enabled-plugin'));
    assert.deepEqual(
      { name: harness.state.actionCalls[0].name, action: harness.state.actionCalls[0].action, enabled: harness.state.actionCalls[0].enabled },
      { name: 'enabled-plugin', action: 'set-enabled', enabled: false },
    );
    assert.equal(powerButtons().find((node) => node.props['aria-label'] === '启用 enabled-plugin')?.props['aria-pressed'], false);
    assert.equal(powerButtons().find((node) => node.props['aria-label'] === '启用 enabled-plugin')?.props.className.includes(' on'), false);
    assert.match(harness.rowHealthText('enabled-plugin'), /未启用/);
    assert.match(harness.feedbackText(), /已关闭 enabled-plugin/);

    await harness.clickAriaLabel('启用 disabled-plugin');
    await harness.waitFor('disabled plugin toggles on', () => powerButtons().some((node) => node.props['aria-label'] === '关闭 disabled-plugin'));
    assert.deepEqual(
      { name: harness.state.actionCalls[1].name, action: harness.state.actionCalls[1].action, enabled: harness.state.actionCalls[1].enabled },
      { name: 'disabled-plugin', action: 'set-enabled', enabled: true },
    );
    assert.equal(powerButtons().find((node) => node.props['aria-label'] === '关闭 disabled-plugin')?.props['aria-pressed'], true);
    assert.equal(powerButtons().find((node) => node.props['aria-label'] === '关闭 disabled-plugin')?.props.className.includes(' on'), true);
    assert.match(harness.rowHealthText('disabled-plugin'), /扩展正常/);
    assert.match(harness.feedbackText(), /已启用 disabled-plugin/);
    harness.assertNoRuntimeErrors();
  } finally {
    harness.dispose();
  }
});

// --------------------------------------------------------------- runner
async function main() {
  let failed = 0;
  for (const entry of scenarios) {
    try {
      await entry.fn();
      console.log(`PASS ${entry.name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${entry.name}`);
      console.error(error && error.stack ? error.stack : String(error));
    }
  }
  console.log(`\n${scenarios.length - failed}/${scenarios.length} client regression scenarios passed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error('FATAL:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
