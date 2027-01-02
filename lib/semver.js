export function parseVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
    String(value ?? '').trim(),
  );
  if (!match) return null;
  const pre = match[4] ? match[4].split('.') : [];
  // SemVer numeric prerelease identifiers are non-negative integers without
  // leading zeroes. Rejecting them here keeps "latest" selection and rollback
  // ordering consistent instead of silently coercing malformed releases.
  if (pre.some((part) => /^\d+$/.test(part) && part.length > 1 && part.startsWith('0'))) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    core: [match[1], match[2], match[3]],
    pre,
  };
}

/** Compare non-negative decimal strings without Number() precision loss. */
function compareDecimal(left, right) {
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left === right ? 0 : left < right ? -1 : 1;
}

/** Semver comparison for the shapes a plugin registry publishes; null when unparsable. */
export function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    const order = compareDecimal(a.core[index], b.core[index]);
    if (order !== 0) return order;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  const length = Math.max(a.pre.length, b.pre.length);
  for (let index = 0; index < length; index += 1) {
    const one = a.pre[index];
    const two = b.pre[index];
    if (one === undefined) return -1;
    if (two === undefined) return 1;
    if (one === two) continue;
    const oneNumeric = /^\d+$/.test(one);
    const twoNumeric = /^\d+$/.test(two);
    if (oneNumeric && twoNumeric) return compareDecimal(one, two);
    if (oneNumeric) return -1;
    if (twoNumeric) return 1;
    return one < two ? -1 : 1;
  }
  return 0;
}
