import { SELF_NAME } from './constants.js';
import { report, pushError } from './report.js';
import { recordUpdateHistoryResult } from './history.js';
import { moveRowBucket } from './restore.js';
import { pruneIgnoredVersions } from './ignore.js';

export const settleUpdatedRow = (
  name,
  version,
  application,
  { bundle = null, release = false, checkpointId = null, moveBucket = true } = {},
) => {
  const row = (report.plugins ?? []).find((item) => item.name === name);
  if (!row) return;
  const previous = row.from;
  const previousStatus = row.status;
  row.to = version;
  row.from = version;
  row.status = 'updated';
  row.note =
    application === 'restart-required' ? 'restart-required' : name === SELF_NAME ? 'self-updated' : null;
  delete row.ignoredVersion;
  pruneIgnoredVersions(name, version);
  // The updater does not expose self-rollback; never record a dead action.
  let recorded = null;
  if (name !== SELF_NAME) {
    const outcome = recordUpdateHistoryResult({
      name,
      from: previous,
      to: version,
      sourceSpec: bundle?.source,
      release,
      application,
      checkpointId,
    });
    recorded = outcome.entry;
    if (!recorded && outcome.warning) {
      // The package update itself succeeded. Keep the row "updated", but make
      // the missing audit entry visible instead of silently pretending that a
      // rollback entry exists.
      row.historyWarning = outcome.warning;
      pushError('history', name, outcome.warning, null, {
        severity: 'warning',
        hint: '更新本身已经完成；历史记录缺失只影响回滚入口，请勿重复安装。修复历史文件后重新检查即可。',
      });
    } else if (recorded) {
      delete row.historyWarning;
    }
  }
  row.rollback = recorded && recorded.rollbackable
    ? { from: recorded.from, to: recorded.to, at: recorded.at, kind: recorded.kind }
    : null;
  // The panel uses this to notice that an update really happened in this
  // session, then reloads once the package operation is no longer busy.
  if (moveBucket) moveRowBucket(previousStatus, 'updated');
  report.installSeq = (report.installSeq ?? 0) + 1;
};
