#!/usr/bin/env node
// Run the dependency-free verification suite in a predictable order.
// Zero runtime dependencies; Node >= 20.
//
// Each suite runs in its own Node process. A suite may report "skipped" by
// exiting with code 77. The per-suite timeout defaults to 10 minutes and can
// be overridden with DSH_UPDATER_TEST_TIMEOUT_MS (positive milliseconds).

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const SKIP_EXIT_CODE = 77;

const configuredTimeout = process.env.DSH_UPDATER_TEST_TIMEOUT_MS;
let timeoutMs = DEFAULT_TIMEOUT_MS;
if (configuredTimeout !== undefined && configuredTimeout !== '') {
  const parsed = Number(configuredTimeout);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.error('run-tests: DSH_UPDATER_TEST_TIMEOUT_MS must be a positive integer (milliseconds)');
    process.exit(1);
  }
  timeoutMs = parsed;
}

const suites = [
  ['architecture', ['tools/architecture-check.mjs']],
  ['client bundle freshness', ['tools/build-client.mjs', '--check']],
  ['client audit', ['tools/client-audit-test.mjs']],
  ['client audit regression', ['tools/client-regression-test.mjs']],
  ['client result integrity', ['tools/client-result-integrity-test.mjs']],
  ['theme and shell', ['tools/theme-check.mjs', 'client.js']],
  ['backend contracts', ['tools/backend-test.mjs']],
  ['desktop restart', ['tools/restart-test.mjs']],
  ['sync and account transfer', ['tools/account-transfer-test.mjs']],
  ['checkpoints', ['tools/checkpoints-test.mjs']],
  ['state reliability', ['tools/state-reliability-test.mjs']],
  ['P0 audit regression', ['tools/audit-p0-regression.mjs']],
  ['semver and scheduler', ['tools/semver-scheduler-test.mjs']],
  ['review actions', ['tools/review-actions-test.mjs']],
  ['review data and recovery', ['tools/review-data-test.mjs']],
  ['review policy and market', ['tools/review-policy-test.mjs']],
  ['review state and settings', ['tools/review-state-test.mjs']],
  ['review secondary actions and export', ['tools/review-secondary-test.mjs']],
  ['review round2 boundaries', ['tools/review-round2-test.mjs']],
  ['restore declarations review', ['tools/restore-review-test.mjs']],
  ['Windows links in restore points', ['tools/windows-link-test.mjs']],
  ['compatibility (0.3/new)', ['tools/compatibility-test.mjs', 'new']],
  ['compatibility (legacy)', ['tools/compatibility-test.mjs', 'old']],
  ['recovery audit', ['tools/recovery-audit-test.mjs']],
  ['restore and physical fallback', ['tools/restore-test.mjs']],
  ['security hardening', ['tools/security-hardening-test.mjs']],
  ['stress corpus', ['tools/stress-test.mjs']],
];

const started = Date.now();
let passed = 0;
let failed = 0;
let skipped = 0;
let timeouts = 0;

console.log(`run-tests: ${suites.length} suites, ${(timeoutMs / 1000).toFixed(1)}s timeout per suite`);

for (const [label, args] of suites) {
  const at = Date.now();
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
    timeout: timeoutMs,
    killSignal: 'SIGTERM',
  });
  const seconds = ((Date.now() - at) / 1000).toFixed(1);
  const timedOut = result.error?.code === 'ETIMEDOUT'
    || (result.status === null && result.signal === 'SIGTERM' && Date.now() - at >= timeoutMs);
  if (timedOut) {
    timeouts += 1;
    console.error(`\nrun-tests: TIMEOUT at ${label} after ${seconds}s (limit ${(timeoutMs / 1000).toFixed(1)}s)`);
    continue;
  }
  if (result.error) {
    failed += 1;
    console.error(`\nrun-tests: ERROR at ${label}: ${result.error.message}`);
    continue;
  }
  if (result.status === SKIP_EXIT_CODE) {
    skipped += 1;
    console.log(`\n[run-tests] ${label}: SKIPPED (exit ${SKIP_EXIT_CODE}, ${seconds}s)`);
    continue;
  }
  if (result.status !== 0) {
    failed += 1;
    console.error(`\nrun-tests: FAIL at ${label} (exit ${result.status ?? 'signal'})`);
    continue;
  }
  passed += 1;
  console.log(`\n[run-tests] ${label}: OK (${seconds}s)`);
}

const summary = `${suites.length} suites: ${passed} passed, ${failed} failed, ${skipped} skipped, ${timeouts} timeouts`;
console.log(`\nrun-tests: ${failed || timeouts ? 'FAIL' : 'PASS'} — ${summary} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exitCode = failed || timeouts ? 1 : 0;
