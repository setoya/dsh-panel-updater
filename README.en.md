> Friend link: [LINUX DO](https://linux.do/) · This project acknowledges and links to the LINUX DO community.

<div align="center">
  <img src="https://raw.githubusercontent.com/setoya/dsh-panel-updater/v1.2.6/docs/assets/readme-banner-en.svg" width="920" alt="dsh-panel-updater — Update with confidence. Keep a way back.">
  <h1>dsh-panel-updater</h1>
  <p><strong>A sidebar updater for DeepSeek Harness: understand versions, dependencies and extensions — and keep a verified way back.</strong></p>
  <p>
    <a href="https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/README.md">简体中文</a> · <a href="https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/README.en.md"><strong>English</strong></a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/dsh-panel-updater"><img src="https://img.shields.io/npm/v/dsh-panel-updater?style=flat-square&logo=npm&color=2563eb" alt="npm version"></a>
    <a href="https://github.com/setoya/dsh-panel-updater/releases/latest"><img src="https://img.shields.io/github/v/release/setoya/dsh-panel-updater?style=flat-square&label=release&color=8b5cf6" alt="GitHub release"></a>
    <a href="https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/LICENSE"><img src="https://img.shields.io/badge/license-MITNC--1.0-red?style=flat-square" alt="MIT + NO CLAUDE License"></a>
    <a href="https://github.com/setoya/dsh-panel-updater"><img src="https://img.shields.io/github/stars/setoya/dsh-panel-updater?style=flat-square&logo=github&label=stars&color=7c3aed" alt="GitHub stars"></a>
    <a href="https://dshopen.org/zh/plugins/dsh-panel-updater/"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.polang.workers.dev%2Fbadge%2Fdsh-panel-updater.json&amp;style=flat-square" alt="dshopen plugin market"></a>
  </p>
</div>

`dsh-panel-updater` is a plugin-management panel for DeepSeek Harness. It brings plugin versions, dependency completeness and extension load health into one place: inspect, update, understand why something failed to load, repair it, and save verified local restore points around changes.

Once a profile has a dozen plugins, only three questions really matter: **what should be updated, why is something broken, and how do I get back if a change goes wrong?** The updater is built around those questions, with plugin-source management, cross-device migration and optional automation alongside them.

> This page describes the plugin's current installation, features and boundaries. Release-specific changes, fixes and upgrade notes live in [GitHub Releases](https://github.com/setoya/dsh-panel-updater/releases). For interface illustrations, see the [preview gallery](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/docs/PREVIEWS.md).

---

## What it does

### See every plugin clearly

- **Separate installed sources.** Cloud installations and local links are grouped apart. The updater appears in its own list too: an npm installation can update itself here, while local directories, linked checkouts, Git installs and `.tgz` source installs are inspected without overwriting their source.
- **Surface what needs attention first.** Failed extensions, available upgrades, missing dependencies and unresolved npm aliases come first; healthy plugins stay quiet below them.
- **Four read-only columns.** Name and source, extension health, version and status. Wide panels keep the columns aligned; narrow panels fold into two compact lines without hiding the version or status.
- **Status filters.** All, updatable, issues, unchecked, ignored and up to date. Secondary filters with a zero count are hidden automatically. A plugin whose source cannot be checked can dismiss that notice from its details; it moves to Ignored without hiding a newer updatable release and can be restored for checking at any time.
- **Details where you click.** Click any row, plugin name or chevron to inspect its description, dependencies, DSH requirements, diagnostics and per-plugin actions. There is no separate actions column, and no repeating wall of buttons in every row.
- **Sorting and paging.** Default attention order, name or install time; 10, 20 or 30 rows per page. The footer shows the updater version actually loaded by the current process.

### Update, hold and roll back

- **Automatic or on demand.** Opening the panel first shows the saved report without blocking the UI. With scheduled checks on, the Host timer owns freshness and opening the panel is read-only; with scheduled checks off, opening rechecks silently once the report is older than five minutes. Schedule background checks, check once at startup and choose whether new versions install automatically. Each setting is saved immediately and reschedules its timer without stacking tasks.
- **Regular updates.** Expand a plugin and choose “Update to this version”, or use the header's batch upgrade button. npm registry packages, npm aliases, supported npm registry archives (official npm / npmmirror `.tgz`) and GitHub Release archive sources can be tracked.
- **Visible batch progress with a stop control.** A batch shows completed items, the current plugin and “Stop after this one”. A package operation and its failure recovery finish cleanly; no further plugin is started, and the remaining items stay available for upgrade.
- **Hold only one version.** “Ignore this version” skips just that plugin's current candidate. A newer release is still offered later, and “Restore <version>” is always available in the details.
- **Roll back to any earlier published version.** For regular npm registry, npm-alias and supported npm registry archive installations, the details offer a searchable version history. Pick a version and confirm; DSH validates and installs it. Only versions distributed as DSH plugin packages are listed. A failed rollback is recovered when possible, and a successful rollback holds the version you just left so auto-update does not immediately bring it back.
- **Honest failures.** Errors identify the stage, target and reason. A failed row keeps the working version and its retry entry point; it is never disguised as “up to date”.

### A verified way back: local restore points

- **When they are saved.** For regular npm registry, npm-alias, supported npm registry archive and GitHub Release archive installations, a restore point is saved automatically before an update or rollback. You can also choose “Save restore point” in the details. Each plugin keeps at most eight points, subject to file-count, per-package-size and total-size limits.
- **What they contain.** Installed package files, a per-file SHA-256 manifest, version and source metadata, and the profile declaration files involved in that package operation. Credentials embedded in a source URL are stripped.
- **Inspect and restore.** The status line shows how many restore points are available. Expand the row to inspect the source version, target version, file count, size, time and state. You can “Restore to this version”, restore it again, or delete only that backup. A point that has already been restored successfully stays available.
- **Restoring has its own safety net.** The current version is backed up first, the selected point is checksum-verified again, and DSH installs it before the disk version is checked. A failed restore also attempts to return to the version you started from.
- **Automatic fallback on failure.** When a single update, automatic update, batch item or rollback fails, the updater first tries to recover with the point it just saved. Batch items recover independently and do not block the rest. Only when package-manager recovery fails does it fall back to checksum-verified local files, reporting a required restart when necessary. Damaged, in-use or recovery-pending backups are not silently deleted.
- **Boundaries.** Restore points stay on this machine and are not a transactional snapshot of the whole profile or external data. They contain no chats, credentials, user documents or arbitrary plugin runtime data. A declaration-file fallback can overwrite concurrent edits to that same set of files. Local directories, linked source, Git installs, ordinary URL installs that are not npm registry archives and the updater itself do not create local restore points.

### The updater can safely update itself

An npm-installed updater receives its own upgrade offer. Expand its row and choose “Update and reload”, or let background auto-update handle it. DSH replaces the package and hot-reloads the panel; no manual reinstall or `git pull` is needed.

Self-update leaves a one-time handoff record, so the new instance can confirm “Updated and loaded the new version”. If installation fails, the host cannot activate it, or interruption happens between phases, the running version stays usable and the issue panel explains why with a retry action. The same failed version is not reinstalled in a tight background loop.

The header's batch upgrade applies only to other plugins; it does not include the updater while it is running the batch. The updater can hold or restore an offered version, but it only moves forward: there is no self-rollback, self-uninstall, remount or delete. Local, linked, Git and unsupported self-update archive installations are never overwritten.

### Dependencies and extensions: inspect and repair

- Distinguishes **required** from **optional peer dependencies**. A missing optional peer explains which extra features are limited instead of incorrectly reporting the plugin as broken.
- Extension health comes from the Loader's actual fiber load result. An installed but unselected plugin is marked “Disabled” instead of being misreported as loading. Every plugin row has its own pill switch in the last column to enable or disable the whole bundle directly; the status updates after each action and a required DSH restart is called out explicitly. On the desktop host, every notice that says a DSH restart is needed includes a **Restart DSH** button. The button asks a local helper to stop the app and start it again after the response has been sent; plain browser hosts do not expose this capability and do not show the button. A failed plugin expands into a concrete repair step: remount only its failed extensions, then recheck health. It does not reinstall the package or clear its data.
- **Never call an unconfirmed result a success.** When a host timeout, cancellation or unknown result leaves a complete target version on disk, the row is marked “Unconfirmed” and offers “Recheck” plus “Roll back to the old version” when available, without automatically undoing the completed install. Missing package files or entry points are shown as “Incomplete install” with same-version “Reinstall”, rollback and recheck actions. Reinstall performs a real package installation; ordinary repair still only remounts extensions.
- Missing required peers show the dependency, why it is missing and what it affects, with a copyable description for further help. “Install missing dependencies” appears only when the plugin market really offers a corresponding DSH package; an ordinary library is never presented as an installable plugin.

### Plugin sources, diagnosis and moving devices

- **Plugin sources.** Manage catalog indexes beyond npm and inspect availability, entry count, last read and cache use. Add full `index.json` URLs, GitHub repositories or `owner/repo` shorthand, branch subdirectories, or paste several addresses at once. Built-in presets cover verified `format=1` indexes including dshopen, DSH.SO certified and featured, dsh.market, Awesome DSH Plugin and its jsDelivr mirror, and DSH Find. Entries are deduplicated, and one failing source does not block the others.
- **Actionable problems.** Red marks indicate blocking issues and amber marks indicate notices. Expand an error for raw diagnostics, then retry an action or source, repair, or ignore it as appropriate. A temporarily unreachable index keeps its last good listing with a timestamp; ignored problems are saved in settings and can be restored from the bottom of the panel.
- **Hand off to DeepSeek.** Diagnostics that need external follow-up can be copied as a new-chat instruction. With scheduled checks off, reopening the panel after a report is more than five minutes old silently rechecks, so the panel catches up with work done elsewhere.
- **Sync codes.** Generate a `DSHU1-…` code and copy it straight to the clipboard; the UI shows only a mask and length. Paste it on another device to preview and choose which plugins to install. Codes record platform declarations so incompatible plugins are labelled, and travel directly between devices without a relay server.
- **Account snapshot.** An optional local JSON snapshot that you can place in your own synced storage. DSH has no built-in cloud configuration store, and the updater does not pretend otherwise.
- **Portable local installations.** For `file:` / `link:` plugins, the updater tries to resolve a remote source from a market entry or the package's repository metadata so another device can reinstall it. Only when no remote source exists is a manual copy required.

### Interface and themes

The panel works in DSH desktop and web interfaces and follows the host palette by default. Backgrounds, text, borders and accents prefer current theme tokens, with contrast-aware fallbacks when a host theme omits them. **Red, amber and green are reserved for error, warning and success semantics**, so a theme cannot turn a failure into an ambiguous accent color.

Wide layouts keep four data columns plus a dedicated switch column at the right; narrow layouts reflow the switch and status into a compact card. Sync codes, plugin sources and background check settings open in two focused sheets. Uninstall lives in one red header action that enters multi-select mode and requires confirmation; the updater never uninstalls itself.

![Restore-point panel showing rollback and restore-point hints, with actions to restore or delete points](https://raw.githubusercontent.com/setoya/dsh-panel-updater/v1.2.6/docs/previews/v1.2.0-restore-points.png)

*Illustrations use a read-only fixture and fictional data; they are not live installation or runtime status. More states are shown in the [preview gallery](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/docs/PREVIEWS.md).*

---

## Installation

```powershell
dsh plugin add dsh-panel-updater
```

You can also search for `dsh-panel-updater` on DSH's Plugins page, or obtain it from [npm](https://www.npmjs.com/package/dsh-panel-updater) / [GitHub Releases](https://github.com/setoya/dsh-panel-updater/releases). Once installed, a circular-arrow icon appears in the sidebar; click it to open the panel.

**Requirements**

- DSH: `>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1`.
- Profiles: `desktop` and `web`; Node.js 20+ for the runtime.
- No third-party runtime dependencies. The client is shipped with the plugin and needs no separate build.

**DSH 0.4 and later**

- Starting with DSH 0.4 there is no artificial upper bound for future versions. On startup the updater probes the host's actual `pluginManager`, `pluginMarket` and version source, and reports the running host version and discovered capabilities instead of assuming every API exists.
- If a newer DSH temporarily omits `updateBundle`, `installBundle`, `removeBundle` or the remount APIs, the panel can still inspect, filter and check versions. The affected write actions are disabled with an explanation of the missing API, and the server rejects those calls rather than attempting a half-applied change.
- HTTP admission on 0.3 continues to use `connection.admit`. Authentication prefers the 0.4 service key `connection:authentication` and falls back to `connection.authentication` on older hosts. This does not bypass host authentication; every management route remains gated by the host.

---

## Settings at a glance

Change these in the “Sync & checks” sheet at the top. They are stored in `<profile>/dsh-updater.settings.json`.

| Setting | Behavior | Default |
|---|---|---|
| Check on a schedule | When off, opening the panel checks only when the report is over five minutes old; Check now is always available | On |
| Check interval | 15 / 30 / 60 / 120 / 240 / 480 / 720 minutes | 120 minutes |
| Check once at startup | With checks enabled, reconcile in the background about 8 seconds after DSH starts | On |
| Install new versions automatically | Installs upgradable items; local and Git source are never overwritten | On |
| Ignored problems | Stored in `ignored`; restore their display at the bottom of the panel | Empty |
| Ignored plugin versions | Stored in `ignoredVersions`; blocks only the exact `name@version` | Empty |
| Ignored unchecked notices | Stored in `ignoredChecks`; hides only the unknown-source notice for `name@current-version`, never an updatable release | Empty |

---

## Privacy, security and boundaries

- **Routes require host authentication.** Every route validates the DSH browser session plus cookie, Host and Origin through `ctx.connection.admit`. An unauthenticated request gets `401`; a cross-site or DNS-rebinding Host gets `403`; a profile without an authentication service gets `503`. There is no loopback-only shortcut.
- **Limited external traffic.** The updater contacts npm, GitHub for Release lookups and published archive downloads, and only the plugin sources you configure. It sends no telemetry or usage analytics.
- **Local paths are checked by real path.** “Local” opens only the active profile, DSH home and real local `file:` / `link:` directories. Symlinks and junctions are resolved before the allowlist check, and network shares are rejected, so a link cannot escape the allowlist.
- **Install sources are restricted to supported forms.** An install spec accepts only supported registry packages, npm aliases, Git (https/ssh) and HTTPS archives; local paths, URL userinfo, unsafe schemes and credential-bearing query/fragment parts are rejected. Sync-code import keeps only specs that pass the same check, and account-snapshot exports and previews omit credentials.
- **State files are written atomically.** Settings, update history, the self-update hand-off and account snapshots are first written to a temporary file and then replaced atomically. History, the self-update hand-off and account snapshots keep the last readable `.bak`, so a damaged primary can fall back to the latest readable copy. Settings use the same atomic replace but have no backup fallback.
- **Request and download limits.** Updater API request bodies are capped at 512 KiB. GitHub Release archives are downloaded only from HTTPS hosts on GitHub, follow at most five redirects, and are checked against an 80 MiB limit using both the declared size and bytes actually read.
- **History and restore points stay local.**
  - `<profile>/dsh-updater-history.json` stores plugin names, source type, operation versions, time, kind and result — not download URLs or credentials.
  - `<profile>/dsh-updater-checkpoints/` holds checksummed local restore points. Defaults: eight per plugin, 256 MiB per package, 512 MiB total and 30,000 files enumerated per package. They are never uploaded and **do not back up** chats, credentials, user documents or arbitrary plugin runtime data. Before restoring, the updater checks the manifests and digests of the package and declaration files; cleanup skips old points marked `needs-recovery` and the target of the current restore, and refuses to create a new point when space is insufficient instead of deleting an existing target.
  - `<profile>/dsh-updater-self-update.json` stores versions, phase and result for one-time self-update handoff, without download URLs, tokens or paths. The updater writes no rollback history for itself.
- **Cancellation and concurrency semantics.** A host `cancelled` result is treated as a failure and rolled back, with no success history written. A concurrent check is queued and runs once after the current operation; `retry-sources` is serialized with checks and mutations.
- **Rollback is not a universal install-anything button.** Arbitrary older versions apply only to regular npm registry, npm-alias and supported npm registry archive installs; GitHub Release `.tgz`, directories, Git and unrecognized archive installs have no npm history. Installing or uninstalling is not a rollback, and changing installation source does not reuse history from the old source.
- **Some features depend on external services.** Anonymous GitHub API calls are rate-limited; the updater then reads the public Releases pages. If both fail it reports throttling and tries again later. Whether a source is readable and lists a plugin is up to that catalog; cached results are only a temporary fallback.
- **An account snapshot is not a cloud service.** It stays on this machine. Use sync codes across devices, or put the snapshot in storage you already sync yourself.
- **A restore point is not a system snapshot.** DSH's package manager remains the primary install path; checksum-verified files are used only when it fails to restore. That fallback covers the plugin package and the declaration files for that operation, not transactional rollback of other plugins or concurrent edits.

Report security issues privately as described in [SECURITY.en.md](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/SECURITY.en.md). Do not put credentials, tokens or private machine details in a public issue.

---

## Contributing

Issues, ideas and code contributions are welcome. Read [CONTRIBUTING.en.md](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/CONTRIBUTING.en.md) before starting; it covers local verification, code conventions and the release process. For security reports, please use the private channel in [SECURITY.en.md](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/SECURITY.en.md) instead of a public issue.

Release-specific changes, fixes and upgrade notes are recorded in [GitHub Releases](https://github.com/setoya/dsh-panel-updater/releases).

## License

[MIT + NO CLAUDE License (MITNC-1.0)](https://github.com/setoya/dsh-panel-updater/blob/v1.2.6/LICENSE) © setoya
