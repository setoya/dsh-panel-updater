import { resolve } from 'node:path';
import { MARKET_PAGE_LIMIT, SOURCE_ATTEMPTS, SOURCE_RETRY_BACKOFF_MS } from './constants.js';
import { messageOf } from './util.js';
import { compareVersions } from './semver.js';
import { isStableRelease } from './versions.js';
import { report, pushError } from './report.js';

export const sourceCache = new Map();

const MAX_SOURCE_PAGES = 20;
const SOURCE_CACHE_LIMIT = 64;

/**
 * The highest stable version an index offers for one entry (never first-wins).
 * Prereleases are excluded by the same shared policy the registry uses, so an
 * automatic update cannot install a beta just because a market lists it.
 */
const bestOffered = (entry) => {
  const versions = Array.isArray(entry?.versions) ? entry.versions : [];
  let best = null;
  const consider = (item, installSpec = null) => {
    if (!isStableRelease(item)) return;
    const version = item.version.trim();
    if (!best || (compareVersions(version, best.version) ?? -1) === 1) {
      best = { version, installSpec: installSpec ?? item.install?.spec ?? null };
    }
  };
  for (const item of versions) consider(item);
  const fallback = typeof entry?.defaultVersion === 'string' ? entry.defaultVersion.trim() : '';
  if (fallback) {
    const match = versions.find(
      (item) => typeof item?.version === 'string' && item.version.trim() === fallback,
    );
    consider(
      { version: fallback, prerelease: match?.prerelease },
      match?.install?.spec ?? null,
    );
  }
  return best;
};

/** Keep a bounded source cache and refresh the recency of a retained record. */
const rememberSource = (url, record) => {
  if (sourceCache.has(url)) {
    sourceCache.delete(url);
  } else if (sourceCache.size >= SOURCE_CACHE_LIMIT) {
    const oldest = sourceCache.keys().next().value;
    if (oldest !== undefined) sourceCache.delete(oldest);
  }
  sourceCache.set(url, record);
};

export async function readSources(market) {
  const entries = new Map();
  // Across indexes (and across cached fallbacks) the newest valid stable
  // version wins; ties keep the entry from the earlier index. An invalid or
  // prerelease version never occupies the slot, including entries that were
  // cached before the policy was unified.
  const mergeInto = (target, source) => {
    for (const [name, value] of source ?? []) {
      if (typeof value?.version !== 'string' || !isStableRelease(value)) continue;
      const known = target.get(name);
      if (known && compareVersions(value.version, known.version) !== 1) continue;
      target.set(name, value);
    }
    return target;
  };
  const merge = (source) => mergeInto(entries, source);
  let indexes = [];
  try {
    const listed = market.listIndexes();
    if (!Array.isArray(listed)) throw new Error('pluginMarket.listIndexes() did not return an array');
    indexes = listed.filter((index) => index && typeof index.url === 'string');
  } catch (error) {
    pushError('source-list', null, error, null, {
      severity: 'warning',
      hint: '插件版本仍按 npm 源核对，更新不受影响。',
    });
    return { entries, indexes: [] };
  }
  for (const index of indexes) {
    const cached = sourceCache.get(index.url) ?? null;
    const row = {
      url: index.url,
      title: index.title ?? null,
      error: null,
      warning: null,
      entries: 0,
      reachable: false,
      attempts: 0,
      stale: false,
      complete: false,
      truncated: false,
      cacheUsed: false,
      pages: 0,
      status: 'unreachable',
      fetchedAt: cached ? cached.at : null,
    };
    report.sources.push(row);
    // The cached `index.error` is only the previous read's verdict: always try
    // again, otherwise a recovered source could never clear its own warning.
    let offset = 0;
    try {
      const fetched = new Map();
      let more = true;
      let page = 0;
      for (; page < MAX_SOURCE_PAGES; page += 1) {
        // The first page decides whether the source is alive at all, so it is the
        // one worth retrying; later pages reuse the cached document.
        let result = null;
        let failure = null;
        for (let attempt = 0; attempt < (page === 0 ? SOURCE_ATTEMPTS : 1); attempt += 1) {
          row.attempts = attempt + 1;
          try {
            result = await market.search(index.url, {
              sort: { kind: 'published', direction: 'desc' },
              offset,
              limit: MARKET_PAGE_LIMIT,
              // The first page re-reads the document and refreshes the cache;
              // later pages must hit that cache instead of re-downloading it.
              refresh: page === 0,
            });
            failure = null;
            break;
          } catch (error) {
            failure = error;
            if (attempt + 1 < SOURCE_ATTEMPTS) {
              await new Promise((resolve) => setTimeout(resolve, SOURCE_RETRY_BACKOFF_MS * (attempt + 1)));
            }
          }
        }
        if (!result) throw failure;
        for (const entry of result.entries) {
          const chosen = bestOffered(entry);
          if (!chosen) continue;
          const offered = chosen.version;
          const known = fetched.get(entry.name);
          if (known && compareVersions(offered, known.version) !== 1) continue;
          fetched.set(entry.name, {
            url: index.url,
            version: offered,
            status: entry.installation?.status ?? null,
            homepage: typeof entry.homepage === 'string' ? entry.homepage : null,
            repository: entry.repository ?? null,
            author: typeof entry.author === 'string' ? entry.author : null,
            installSpec: chosen.installSpec,
          });
        }
        row.pages = page + 1;
        if (result.nextOffset === null || result.nextOffset === undefined) {
          more = false;
          break;
        }
        offset = result.nextOffset;
      }
      const truncated = more;
      const now = Date.now();
      if (!truncated) {
        rememberSource(index.url, { at: now, entries: fetched, complete: true });
        merge(fetched);
        row.reachable = true;
        row.complete = true;
        row.status = 'complete';
        row.entries = fetched.size;
        row.fetchedAt = now;
      } else {
        // The page cap is a partial read, never a successful full listing.
        // Keep a complete cached snapshot untouched and merge it with what was
        // read now; a partial cache is extended, never discarded.
        const combined = new Map(fetched);
        if (cached) mergeInto(combined, cached.entries);
        if (cached && cached.complete === true) {
          rememberSource(index.url, cached);
        } else {
          rememberSource(index.url, { at: now, entries: combined, complete: false });
        }
        merge(combined);
        row.reachable = true;
        row.stale = true;
        row.complete = false;
        row.truncated = true;
        row.cacheUsed = Boolean(cached);
        row.status = 'truncated';
        row.entries = combined.size;
        row.fetchedAt = cached ? cached.at : now;
        row.warning =
          `索引读取达到 ${MAX_SOURCE_PAGES} 页上限，列表可能不完整` +
          `${cached ? '；已保留并合并上次缓存' : ''}`;
      }
    } catch (error) {
      if (cached) {
        // This index is known to answer sometimes; a timeout must not blank the
        // panel or raise a warning while a good document is still usable. It is
        // not "reachable" for this cycle: activation must be able to retry, and
        // the row says the data is a cached snapshot rather than a fresh read.
        merge(cached.entries);
        row.reachable = false;
        row.stale = true;
        row.complete = cached.complete === true;
        row.truncated = false;
        row.cacheUsed = true;
        row.status = 'stale';
        row.entries = cached.entries.size;
        row.error = messageOf(error);
        row.fetchedAt = cached.at;
      } else {
        row.status = 'unreachable';
        row.error = messageOf(error);
        pushError('source-search', index.url, error, null, {
          severity: 'warning',
          hint:
            '插件版本仍按 npm 源核对，更新不受影响。可以点「重试源」单独重读，或到下面管理插件源。',
        });
      }
    }
  }
  return { entries, indexes };
}
