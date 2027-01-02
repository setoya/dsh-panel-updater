#!/usr/bin/env node
// Regression coverage for the unified automatic-update policy:
// - market and registry never auto-select prereleases;
// - registry lookup failures are not presented as an empty "current" answer;
// - a market read reports complete / page-cap truncated / stale-cache fallback /
//   unreachable separately, and never overwrites a complete cache with a
//   partial (capped) read.
// Standalone on purpose: the only file this task may add is this test.
import assert from 'node:assert/strict';
import { readSources, sourceCache } from '../lib/market.js';
import { isStableRelease, pickRegistryVersion, rollbackCandidates } from '../lib/versions.js';
import { report } from '../lib/report.js';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const reset = () => {
  sourceCache.clear();
  report.sources = [];
  report.errors = [];
};

// A market entry shaped like the real index: every offered version carries its
// install spec, and the default version is a separate field.
const flatEntry = (name, versions, defaultVersion) => ({
  name,
  ...(defaultVersion === undefined ? {} : { defaultVersion }),
  versions: versions.map((item) => ({
    version: item,
    install: { spec: `${name}@${item}` },
  })),
  installation: { status: 'listed' },
});

const listed = (...versions) => ({ status: 'listed', versions: versions.map((version) => ({ version })) });

const singleSourceMarket = (url, search, title = 'Fixture source') => ({
  listIndexes: () => [{ url, title }],
  search,
});

const chooseFromMarket = async (versions) => {
  reset();
  const urls = versions.map((version, index) => `https://fixture.invalid/${index}/${version}`);
  const out = await readSources({
    listIndexes: () => urls.map((url) => ({ url })),
    search: async (url) => {
      const index = urls.indexOf(url);
      return {
        entries: [flatEntry('fixture-plugin', [versions[index]])],
        nextOffset: null,
      };
    },
  });
  return out.entries.get('fixture-plugin')?.version ?? null;
};

test('one shared stable policy for registry and market', async () => {
  const from = '1.0.0';
  const to = '2.0.0';
  const pre = '3.0.0-beta.1';

  const registry = pickRegistryVersion(listed(from, to, pre));
  assert.equal(registry.ok, true);
  assert.equal(registry.status, 'selected');
  assert.equal(registry.version, to);
  assert.equal(registry.problem, null);

  // Same offer is chosen from the market regardless of source order.
  assert.equal(await chooseFromMarket([to, pre]), to);
  assert.equal(await chooseFromMarket([pre, to]), to);
  assert.equal(await chooseFromMarket([to, pre]), registry.version);

  // Newer stable beats a numerically higher prerelease, in both index orders.
  assert.equal(await chooseFromMarket([to, pre]), to);
  assert.equal(await chooseFromMarket([pre, to]), to);

  // Sorting is numeric SemVer, not lexicographic: 1.10.0 > 1.9.0.
  assert.equal(pickRegistryVersion(listed('1.9.0', '1.10.0')).version, '1.10.0');
  assert.equal(await chooseFromMarket(['1.9.0', '1.10.0']), '1.10.0');

  // A defaultVersion that is a prerelease is not allowed to win over a stable
  // version list; a stable defaultVersion still participates normally.
  reset();
  const url = 'https://fixture.invalid/default.json';
  let entries = [
    flatEntry('alpha', ['1.0.0', '3.0.0-beta.1'], '3.0.0-beta.1'),
    flatEntry('beta', ['1.9.0'], '1.10.0'),
    flatEntry('gamma', ['1.9.0', '1.10.0'], '1.9.0'),
  ];
  const out = await readSources(
    singleSourceMarket(url, async () => ({ entries, nextOffset: null })),
  );
  assert.equal(out.entries.get('alpha')?.version, '1.0.0');
  assert.equal(out.entries.get('beta')?.version, '1.10.0');
  assert.equal(out.entries.get('gamma')?.version, '1.10.0');

  // An entry that only offers a prerelease is not an automatic candidate.
  reset();
  const onlyPre = await readSources(
    singleSourceMarket(url, async () => ({
      entries: [flatEntry('only-pre', ['3.0.0-beta.1'], '3.0.0-beta.1')],
      nextOffset: null,
    })),
  );
  assert.equal(onlyPre.entries.has('only-pre'), false);

  // Registry with only a prerelease: the lookup succeeded, but there is no
  // automatic candidate. It is not a lookup failure and not a chosen version.
  const onlyPreRegistry = pickRegistryVersion(listed('3.0.0-beta.1', '4.0.0-beta.2'));
  assert.equal(onlyPreRegistry.ok, true);
  assert.equal(onlyPreRegistry.status, 'no-candidate');
  assert.equal(onlyPreRegistry.version, null);
  assert.equal(onlyPreRegistry.problem, 'no-compatible-version');
  assert.equal(onlyPreRegistry.reason, 'no-stable-release');

  // An explicit prerelease flag excludes a release even without a suffix.
  assert.equal(isStableRelease({ version: '2.0.0', prerelease: true }), false);
  assert.equal(pickRegistryVersion({ status: 'listed', versions: [{ version: '2.0.0', prerelease: true }] }).version, null);

  // Manual/explicit rollback keeps the full published list, including
  // prereleases; the conservative policy only governs automatic selection.
  const rollback = rollbackCandidates(
    {
      status: 'listed',
      versions: [{ version: '1.5.0' }, { version: '2.0.0-beta.1' }, { version: '0.9.0' }],
    },
    '3.0.0',
  );
  assert.equal(rollback.ok, true);
  assert.deepEqual(rollback.versions.map((item) => item.version), ['2.0.0-beta.1', '1.5.0', '0.9.0']);
  assert.equal(rollback.versions[0].prerelease, true);
});

test('registry lookup failure is explicit, never an empty current answer', async () => {
  const missing = pickRegistryVersion(undefined);
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'failed');
  assert.equal(missing.version, null);
  assert.equal(missing.problem, 'lookup-failed');
  assert.equal(missing.reason, null);

  const refused = pickRegistryVersion({ status: 'refused', problem: 'network', reason: 'offline' });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 'failed');
  assert.equal(refused.version, null);
  assert.equal(refused.problem, 'network');
  assert.equal(refused.reason, 'offline');

  const malformed = pickRegistryVersion({ status: 'listed' });
  assert.equal(malformed.ok, false);
  assert.equal(malformed.status, 'failed');
  assert.equal(malformed.problem, 'invalid-response');

  const empty = pickRegistryVersion({ status: 'listed', versions: [] });
  assert.equal(empty.ok, true);
  assert.equal(empty.status, 'empty');
  assert.equal(empty.version, null);
  assert.equal(empty.problem, null);

  const incompatible = pickRegistryVersion({
    status: 'listed',
    versions: [{ version: '2.0.0', incompatible: true }, { version: 'not-a-version' }],
  });
  assert.equal(incompatible.ok, true);
  assert.equal(incompatible.status, 'no-candidate');
  assert.equal(incompatible.version, null);
  assert.equal(incompatible.problem, 'no-compatible-version');
});

test('complete market read: reachable, complete, fresh, cacheable', async () => {
  reset();
  const url = 'https://fixture.invalid/complete.json';
  const out = await readSources(
    singleSourceMarket(url, async () => ({
      entries: [flatEntry('alpha', ['1.0.0']), flatEntry('beta', ['2.0.0'])],
      nextOffset: null,
    })),
  );
  const row = report.sources.at(-1);
  assert.equal(row.status, 'complete');
  assert.equal(row.reachable, true);
  assert.equal(row.complete, true);
  assert.equal(row.stale, false);
  assert.equal(row.truncated, false);
  assert.equal(row.cacheUsed, false);
  assert.equal(row.error, null);
  assert.equal(row.entries, 2);
  assert.equal(row.pages, 1);
  assert.equal(out.entries.size, 2);
  const cached = sourceCache.get(url);
  assert.equal(cached.complete, true);
  assert.equal(cached.entries.size, 2);
});

test('exactly 20 pages with nextOffset null is complete, not truncated', async () => {
  reset();
  const url = 'https://fixture.invalid/exactly-20.json';
  const observed = [];
  const out = await readSources(
    singleSourceMarket(url, async (target, options) => {
      observed.push(options);
      return {
        entries: [flatEntry(`exact-${options.offset}`, ['1.0.0'])],
        nextOffset: options.offset === 1900 ? null : options.offset + 100,
      };
    }),
  );
  const row = report.sources.at(-1);
  assert.equal(observed.length, 20);
  assert.deepEqual(observed.map((options) => options.offset), Array.from({ length: 20 }, (_, i) => i * 100));
  assert.deepEqual(observed.map((options) => options.refresh), observed.map((_, i) => i === 0));
  assert.equal(row.status, 'complete');
  assert.equal(row.complete, true);
  assert.equal(row.truncated, false);
  assert.equal(row.stale, false);
  assert.equal(row.pages, 20);
  assert.equal(row.entries, 20);
  assert.equal(sourceCache.get(url).complete, true);
  assert.equal(out.entries.size, 20);
});

test('page cap with no cache: truncated state, partial cache, then fallback', async () => {
  reset();
  const url = 'https://fixture.invalid/capped.json';
  const observed = [];
  const out = await readSources(
    singleSourceMarket(url, async (target, options) => {
      observed.push(options);
      return {
        entries: [flatEntry(`page-${options.offset}`, ['1.0.0'])],
        nextOffset: options.offset + 100,
      };
    }),
  );
  const row = report.sources.at(-1);
  assert.equal(observed.length, 20);
  assert.equal(observed.at(-1).offset, 1900);
  assert.equal(row.status, 'truncated');
  assert.equal(row.reachable, true);
  assert.equal(row.complete, false);
  assert.equal(row.truncated, true);
  // A capped read is not a fresh complete snapshot: it must not look like
  // `reachable: true, stale: false`.
  assert.equal(row.stale, true);
  assert.equal(row.cacheUsed, false);
  assert.equal(row.error, null);
  assert.match(String(row.warning), /20 页/);
  assert.equal(row.pages, 20);
  assert.equal(row.entries, 20);
  assert.equal(out.entries.size, 20);
  assert.equal(out.entries.has('page-1900'), true);
  const partial = sourceCache.get(url);
  assert.equal(partial.complete, false);
  assert.equal(partial.entries.size, 20);

  // Next read finds no network at all: the partial cache is still usable, but
  // the row is marked unreachable + stale and never claims a fresh complete read.
  report.sources = [];
  const offline = await readSources(
    singleSourceMarket(url, async () => {
      throw new Error('fixture offline after partial read');
    }),
  );
  const fallback = report.sources.at(-1);
  assert.equal(fallback.status, 'stale');
  assert.equal(fallback.reachable, false);
  assert.equal(fallback.stale, true);
  assert.equal(fallback.complete, false);
  assert.equal(fallback.truncated, false);
  assert.equal(fallback.cacheUsed, true);
  assert.match(String(fallback.error), /fixture offline after partial read/);
  assert.equal(fallback.entries, 20);
  assert.equal(offline.entries.size, 20);
  assert.equal(report.errors.length, 0, 'a usable cached snapshot must not raise a source warning');
});

test('truncated read preserves and merges a complete cache, then falls back to it', async () => {
  reset();
  const url = 'https://fixture.invalid/cache-preserve.json';

  // Seed a complete snapshot: cached-only and alpha@2.0.0.
  await readSources(
    singleSourceMarket(url, async () => ({
      entries: [flatEntry('cached-only', ['1.0.0']), flatEntry('alpha', ['2.0.0'])],
      nextOffset: null,
    })),
  );
  const cachedBefore = sourceCache.get(url);
  assert.equal(cachedBefore.complete, true);
  const cachedAt = cachedBefore.at;

  // A later capped read returns fresh-* entries and a lower alpha version for
  // 20 pages. It must not overwrite the complete cache and must report truncation.
  await new Promise((resolve) => setTimeout(resolve, 5));
  report.sources = [];
  const truncated = await readSources(
    singleSourceMarket(url, async (target, options) => ({
      entries: [
        flatEntry(`fresh-${options.offset}`, ['1.0.0']),
        ...(options.offset === 0 ? [flatEntry('alpha', ['1.5.0'])] : []),
      ],
      nextOffset: options.offset + 100,
    })),
  );
  const row = report.sources.at(-1);
  assert.equal(row.status, 'truncated');
  assert.equal(row.reachable, true);
  assert.equal(row.stale, true);
  assert.equal(row.complete, false);
  assert.equal(row.truncated, true);
  assert.equal(row.cacheUsed, true);
  assert.equal(row.fetchedAt, cachedAt);
  assert.equal(row.entries, 22);
  assert.equal(truncated.entries.get('cached-only')?.version, '1.0.0');
  assert.equal(truncated.entries.get('alpha')?.version, '2.0.0', 'the cached higher version wins');
  assert.equal(truncated.entries.get('fresh-0')?.version, '1.0.0');
  assert.equal(truncated.entries.size, 22);

  const cachedAfter = sourceCache.get(url);
  assert.equal(cachedAfter, cachedBefore, 'a complete cache record is retained, not replaced');
  assert.equal(cachedAfter.complete, true);
  assert.equal(cachedAfter.at, cachedAt);
  assert.equal(cachedAfter.entries.size, 2);
  assert.equal(cachedAfter.entries.has('fresh-0'), false);

  // Network failure afterwards falls back to the preserved complete cache.
  report.sources = [];
  const offline = await readSources(
    singleSourceMarket(url, async () => {
      throw new Error('fixture offline after truncated read');
    }),
  );
  const fallback = report.sources.at(-1);
  assert.equal(fallback.status, 'stale');
  assert.equal(fallback.reachable, false);
  assert.equal(fallback.stale, true);
  assert.equal(fallback.complete, true);
  assert.equal(fallback.truncated, false);
  assert.equal(fallback.cacheUsed, true);
  assert.equal(fallback.entries, 2);
  assert.match(String(fallback.error), /fixture offline after truncated read/);
  assert.equal(offline.entries.has('cached-only'), true);
  assert.equal(offline.entries.get('alpha')?.version, '2.0.0');
  assert.equal(offline.entries.has('fresh-0'), false);
  assert.equal(report.errors.length, 0);
});

test('failure on a later page keeps the complete cache and marks stale fallback', async () => {
  reset();
  const url = 'https://fixture.invalid/mid-page-failure.json';
  await readSources(
    singleSourceMarket(url, async () => ({
      entries: [flatEntry('base', ['5.0.0'])],
      nextOffset: null,
    })),
  );
  const cachedBefore = sourceCache.get(url);
  report.sources = [];
  let calls = 0;
  const out = await readSources(
    singleSourceMarket(url, async (target, options) => {
      calls += 1;
      if (options.offset === 0) {
        return { entries: [flatEntry('new', ['1.0.0'])], nextOffset: 100 };
      }
      throw new Error('fixture page 2 failed');
    }),
  );
  const row = report.sources.at(-1);
  assert.equal(calls, 2);
  assert.equal(row.status, 'stale');
  assert.equal(row.reachable, false);
  assert.equal(row.stale, true);
  assert.equal(row.complete, true);
  assert.equal(row.truncated, false);
  assert.equal(row.cacheUsed, true);
  assert.match(String(row.error), /fixture page 2 failed/);
  assert.equal(row.entries, 1);
  assert.equal(out.entries.has('base'), true);
  assert.equal(out.entries.has('new'), false);
  assert.equal(sourceCache.get(url), cachedBefore);
  assert.equal(report.errors.length, 0);
});

test('unreachable with no cache: no stale flag, no cached data, warning recorded', async () => {
  reset();
  const url = 'https://fixture.invalid/unreachable.json';
  const out = await readSources(
    singleSourceMarket(url, async () => {
      throw new Error('fixture source down');
    }),
  );
  const row = report.sources.at(-1);
  assert.equal(row.status, 'unreachable');
  assert.equal(row.reachable, false);
  assert.equal(row.stale, false);
  assert.equal(row.complete, false);
  assert.equal(row.truncated, false);
  assert.equal(row.cacheUsed, false);
  assert.equal(row.entries, 0);
  assert.match(String(row.error), /fixture source down/);
  assert.equal(out.entries.size, 0);
  assert.equal(sourceCache.has(url), false);
  assert.equal(report.errors.length, 1);
  assert.equal(report.errors[0].stage, 'source-search');
});

let passed = 0;
const failures = [];
for (const item of tests) {
  reset();
  try {
    await item.fn();
    passed += 1;
    console.log(`PASS  ${item.name}`);
  } catch (error) {
    failures.push({ name: item.name, error });
    console.log(`FAIL  ${item.name}`);
    console.log(`      ${error?.stack || error}`);
  }
}
console.log('');
console.log(`review-policy-test: ${passed}/${tests.length} passed`);
if (failures.length > 0) process.exitCode = 1;
