import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function syncRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'updater-sync');
}

/** Whether the snapshot directory sits inside a folder that syncs on its own. */
export function detectSyncedFolder(root) {
  const value = String(root ?? '').toLowerCase();
  const known = [
    ['onedrive', 'OneDrive'],
    ['dropbox', 'Dropbox'],
    ['google drive', 'Google Drive'],
    ['googledrive', 'Google Drive'],
    ['nutstore', '坚果云'],
    ['jianguoyun', '坚果云'],
    ['synologydrive', 'Synology Drive'],
    ['icloud', 'iCloud Drive'],
    ['baidunetdisk', '百度网盘'],
  ];
  for (const [needle, label] of known) {
    if (value.includes(needle)) return label;
  }
  return null;
}

export function accountSnapshotFile(key) {
  let safe = String(key ?? '')
    .replace(/[^A-Za-z0-9._@-]/g, '_')
    .slice(0, 120);
  // `.` and `..` survive the character filter and would escape syncRoot().
  if (safe === '' || safe === '.' || safe === '..' || /^\.+$/.test(safe)) safe = 'anonymous';
  return join(syncRoot(), safe, 'setup.json');
}

export function profileRoot() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR;
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'profiles', process.env.DSH_PROFILE || 'desktop');
}

/**
 * Where release tarballs are kept. The profile's package.json records the path
 * it installed from, so this must outlive %TEMP% — otherwise a later pnpm install
 * would meet a dependency whose file disappeared.
 */
export function releaseDownloadDir() {
  const dir = join(profileRoot(), 'dsh-updater-downloads');
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* the write below reports the real error */
  }
  return dir;
}

/** Where the user's settings live: beside the profile, not inside the package. */
export function settingsFile() {
  return join(profileRoot(), 'dsh-updater.settings.json');
}

export function updateHistoryFile() {
  return join(profileRoot(), 'dsh-updater-history.json');
}
