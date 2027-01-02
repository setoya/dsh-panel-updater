/**
 * Public entry: composition root and the stable export surface. The domain
 * modules live next to this file; tests reach them through the same named
 * exports and internals object the pre-split index exposed.
 */
import { apply } from './app.js';
import { compareVersions, parseVersion } from './semver.js';
import { snapshot } from './report.js';
import { runOnce } from './engine.js';
import { categorize } from './health.js';
import { buildLinks, harnessVersion, probeCapabilities } from './manifests.js';
import {
  resolveRemoteSpec, sourceKind, npmArchiveSource, replacementInstallSpec,
  rollbackSourceInfo, installableSpec, portableInstallSpec,
} from './specs.js';
import { revealRoots, revealAllowed } from './http.js';
import { requiredHostRange } from './versions.js';
import { restorePoint, checkpointForUpdate } from './restore.js';
import {
  trustedReleaseUrl, trustedGithubAssetApiUrl, fetchGithubReleaseAsset, fetchTrustedRelease,
} from './release.js';

export { apply };
export { revealAllowed };
export { installableSpec, portableInstallSpec };
export { trustedReleaseUrl, fetchTrustedRelease, trustedGithubAssetApiUrl, fetchGithubReleaseAsset };

/** Exported for tests and for a future tool surface. */
export const internals = {
  compareVersions,
  parseVersion,
  snapshot,
  runOnce,
  categorize,
  buildLinks,
  resolveRemoteSpec,
  sourceKind,
  revealRoots,
  revealAllowed,
  probeCapabilities,
  harnessVersion,
  requiredHostRange,
  restorePoint,
  npmArchiveSource,
  replacementInstallSpec,
  rollbackSourceInfo,
  installableSpec,
  portableInstallSpec,
  trustedReleaseUrl,
  trustedGithubAssetApiUrl,
  fetchGithubReleaseAsset,
  fetchTrustedRelease,
  checkpointForUpdate,
};
