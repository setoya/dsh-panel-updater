import { readManifest } from './manifests.js';
import { parseVersion, compareVersions } from './semver.js';

function parsePartialVersion(text) {
  const match = /^v?([0-9]+|[xX*])(?:\.([0-9]+|[xX*]))?(?:\.([0-9]+|[xX*]))?(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(text);
  if (!match) return null;
  if ([match[1], match[2], match[3]].some((part) => typeof part === 'string' && /^0\d/.test(part))) return null;
  const numeric = (part) => (part === undefined || /^[xX*]$/.test(part) ? null : Number(part));
  let major = numeric(match[1]);
  let minor = numeric(match[2]);
  let patch = numeric(match[3]);
  const prerelease = match[4] ?? null;
  if (major === null) {
    minor = null;
    patch = null;
  } else if (minor === null) {
    patch = null;
  }
  if (prerelease && patch === null) return null;
  if (prerelease && !parseVersion(`${major}.${minor}.${patch}-${prerelease}`)) return null;
  return { major, minor, patch, prerelease };
}

function versionAt(major, minor = 0, patch = 0, prerelease = null) {
  return `${major}.${minor}.${patch}${prerelease ? `-${prerelease}` : ''}`;
}

function expandComparator(operator, parts) {
  const { major, minor, patch, prerelease } = parts;
  if (operator === '^' || operator === '~') {
    if (major === null) return [];
    const lower = versionAt(major, minor ?? 0, patch ?? 0, prerelease);
    let upper;
    if (operator === '~') {
      upper = minor === null ? versionAt(major + 1, 0, 0, '0') : versionAt(major, minor + 1, 0, '0');
    } else if (major > 0) {
      upper = versionAt(major + 1, 0, 0, '0');
    } else if (minor === null) {
      upper = versionAt(1, 0, 0, '0');
    } else if (minor > 0) {
      upper = versionAt(0, minor + 1, 0, '0');
    } else if (patch === null) {
      upper = versionAt(0, 1, 0, '0');
    } else {
      upper = versionAt(0, 0, patch + 1, '0');
    }
    return [{ op: '>=', version: lower }, { op: '<', version: upper }];
  }
  if (operator === '' || operator === '=') {
    if (major === null) return [];
    if (minor === null) {
      return [{ op: '>=', version: versionAt(major) }, { op: '<', version: versionAt(major + 1, 0, 0, '0') }];
    }
    if (patch === null) {
      return [{ op: '>=', version: versionAt(major, minor) }, { op: '<', version: versionAt(major, minor + 1, 0, '0') }];
    }
    return [{ op: '=', version: versionAt(major, minor, patch, prerelease) }];
  }
  if (major === null) {
    // Comparing against "any version": >= / <= are trivially true; the
    // strict directions can never match.
    if (operator === '>=' || operator === '<=') return [];
    return [{ op: 'never', version: '0.0.0' }];
  }
  if (operator === '>=' || operator === '>') {
    if (minor === null) return [{ op: '>=', version: versionAt(major + (operator === '>' ? 1 : 0)) }];
    if (patch === null) return [{ op: '>=', version: versionAt(major, minor + (operator === '>' ? 1 : 0)) }];
    return [{ op: operator, version: versionAt(major, minor, patch, prerelease) }];
  }
  if (operator === '<' || operator === '<=') {
    if (minor === null) {
      return operator === '<'
        ? [{ op: '<', version: versionAt(major, 0, 0, '0') }]
        : [{ op: '<', version: versionAt(major + 1, 0, 0, '0') }];
    }
    if (patch === null) {
      return operator === '<'
        ? [{ op: '<', version: versionAt(major, minor, 0, '0') }]
        : [{ op: '<', version: versionAt(major, minor + 1, 0, '0') }];
    }
    return [{ op: operator, version: versionAt(major, minor, patch, prerelease) }];
  }
  return null;
}

function expandHyphen(left, right) {
  const lo = parsePartialVersion(left);
  const hi = parsePartialVersion(right);
  if (!lo || !hi) return null;
  const comparators = [];
  if (lo.major !== null) {
    comparators.push({
      op: '>=',
      version: lo.patch === null
        ? versionAt(lo.major, lo.minor ?? 0)
        : versionAt(lo.major, lo.minor, lo.patch, lo.prerelease),
    });
  }
  if (hi.major !== null) {
    if (hi.minor === null) comparators.push({ op: '<', version: versionAt(hi.major + 1, 0, 0, '0') });
    else if (hi.patch === null) comparators.push({ op: '<', version: versionAt(hi.major, hi.minor + 1, 0, '0') });
    else comparators.push({ op: '<=', version: versionAt(hi.major, hi.minor, hi.patch, hi.prerelease) });
  }
  return comparators;
}

function parseComparatorSet(text) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const normalized = trimmed.replace(/(>=|<=|\^|~|>|<|=)\s+/g, '$1').replace(/\s+/g, ' ');
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(normalized);
  if (hyphen) return expandHyphen(hyphen[1], hyphen[2]);
  const comparators = [];
  for (const token of normalized.split(' ')) {
    const match = /^(>=|<=|\^|~|>|<|=)?(.*)$/.exec(token);
    if (!match) return null;
    const parts = parsePartialVersion(match[2]);
    if (!parts) return null;
    const expanded = expandComparator(match[1] ?? '', parts);
    if (expanded === null) return null;
    comparators.push(...expanded);
  }
  return comparators;
}

function comparatorMatches(comparator, version) {
  if (comparator.op === 'never') return false;
  const order = compareVersions(version, comparator.version);
  if (order === null) return false;
  if (comparator.op === '=') return order === 0;
  if (comparator.op === '>') return order > 0;
  if (comparator.op === '>=') return order >= 0;
  if (comparator.op === '<') return order < 0;
  return order <= 0;
}

/** npm-style semver range check for peerDependencies (no prerelease opt-in). */
export function satisfiesRange(installed, range) {
  const parsed = parseVersion(installed);
  if (!parsed) return false;
  const version = `${parsed.core.join('.')}${parsed.pre.length ? `-${parsed.pre.join('.')}` : ''}`;
  const sets = String(range ?? '').split('||').map((part) => parseComparatorSet(part));
  if (sets.some((set) => set === null)) return false;
  return sets.some((set) => {
    if (!set.every((comparator) => comparatorMatches(comparator, version))) return false;
    if (parsed.pre.length === 0) return true;
    // A prerelease only opts in when a comparator mentions a prerelease of the
    // same major.minor.patch tuple (npm semver default behavior).
    return set.some((comparator) => {
      if (comparator.op === 'never') return false;
      const bound = parseVersion(comparator.version);
      return Boolean(bound && bound.pre.length > 0
        && bound.core[0] === parsed.core[0] && bound.core[1] === parsed.core[1] && bound.core[2] === parsed.core[2]);
    });
  });
}

// ------------------------------------------------------------ health checks --

/** Peer packages the Harness always provides; never reported as missing. */
export const PROVIDED_PEERS = new Set(['react', 'react-dom', 'node', 'dsh', 'cordis']);

/**
 * Inspect one package's declared requirements.
 * Only `peerDependencies` are inspected: regular dependencies are pnpm's
 * business, and every `@deepseek-ai/*` peer ships with the installation.
 * `peerDependenciesMeta.optional` decides whether a gap is a problem or a note:
 * an optional peer that is absent only disables the feature that needs it.
 */
export function checkDependencies(name, manifest) {
  if (!manifest) {
    return {
      declared: [], missing: [], optionalMissing: [], incompatible: [], mismatched: [],
      complete: true, installable: [], dsh: null,
    };
  }
  const peers =
    manifest.peerDependencies && typeof manifest.peerDependencies === 'object'
      ? manifest.peerDependencies
      : {};
  const meta =
    manifest.peerDependenciesMeta && typeof manifest.peerDependenciesMeta === 'object'
      ? manifest.peerDependenciesMeta
      : {};
  const declared = [];
  const missing = [];
  const optionalMissing = [];
  const incompatible = [];
  for (const dep of Object.keys(peers)) {
    const optional = Boolean(meta[dep] && meta[dep].optional);
    const range = String(peers[dep]);
    declared.push({ name: dep, range, optional });
    if (PROVIDED_PEERS.has(dep)) continue;
    if (dep.startsWith('@deepseek-ai/')) continue;
    if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(dep)) continue;
    const installed = readManifest(dep);
    if (!installed) {
      if (optional) optionalMissing.push(dep);
      else missing.push(dep);
      continue;
    }
    const version = typeof installed.version === 'string' ? installed.version : null;
    if (satisfiesRange(version, range)) continue;
    incompatible.push({ name: dep, range, installed: version, optional });
  }
  // Current DSH releases read engines.dsh (and ignore peers when it is set).
  // Keep the old locations only as fallbacks for older manifests.
  const declaredRange =
    (manifest.engines && typeof manifest.engines.dsh === 'string' ? manifest.engines.dsh : null) ??
    (manifest.dsh && manifest.dsh.engines && typeof manifest.dsh.engines.dsh === 'string'
      ? manifest.dsh.engines.dsh
      : null) ??
    (peers['@deepseek-ai/dsh'] ? String(peers['@deepseek-ai/dsh']) : null);
  // An empty/blank engines.dsh is a declaration gap, not "no requirement".
  const dsh = typeof declaredRange === 'string' && declaredRange.trim() ? declaredRange.trim() : null;
  // Optional peers that are absent (or incompatible) only disable their extra
  // feature; they do not make the dependency set incomplete.
  const complete = missing.length === 0 && incompatible.every((item) => item.optional);
  return {
    declared, missing, optionalMissing, incompatible, mismatched: incompatible,
    complete, installable: [], dsh,
  };
}

/** Which group a row belongs to in the panel. */
export function categorize(bundle) {
  const raw = String(bundle.source ?? '');
  if (/^(file|link):/i.test(raw)) return 'local';
  if (bundle.update === 'git' || /^git(\+|@|:)/i.test(raw)) return 'git';
  return 'registry';
}

/** Map every Loader entry of a bundle to its live fiber state. */
export function runtimeHealth(bundle, entries) {
  const rows = Array.isArray(bundle.rows) ? bundle.rows : [];
  const live = rows.map((row) => {
    const found = row.entryId ? entries.get(String(row.entryId)) ?? null : null;
    return {
      entryId: row.entryId ?? null,
      moduleName: row.moduleName ?? null,
      phase: found ? found.fiberPhase ?? null : null,
      enabled: found ? found.enabled !== false : null,
      diagnostic: found && found.diagnostic ? String(found.diagnostic).slice(0, 400) : null,
    };
  });
  const failed = live.filter((item) => item.phase === 'failed' || Boolean(item.diagnostic)).length;
  return { rows: live, failed, total: live.length };
}
