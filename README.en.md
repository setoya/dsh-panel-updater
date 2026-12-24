<div align="center">
  <img src="./docs/assets/readme-banner-en.svg" width="920" alt="dsh-panel-updater — Update with confidence. Keep a way back.">
  <h1>dsh-panel-updater</h1>
  <p><strong>The DeepSeek Harness sidebar updater: see what each plugin needs, update safely, repair what is broken, and carry your setup to another device.</strong></p>
  <p>
    <a href="./README.en.md"><strong>English</strong></a> · <a href="./README.md">简体中文</a>
  </p>
  <p>
    <a href="https://www.npmjs.com/package/dsh-panel-updater"><img src="https://img.shields.io/npm/v/dsh-panel-updater?style=flat-square&logo=npm&color=2563eb" alt="npm version"></a>
    <a href="https://github.com/setoya/dsh-panel-updater/releases/latest"><img src="https://img.shields.io/github/v/release/setoya/dsh-panel-updater?style=flat-square&label=release&color=8b5cf6" alt="GitHub release"></a>
    <a href="./LICENSE"><img src="https://img.shields.io/github/license/setoya/dsh-panel-updater?style=flat-square&color=22c55e" alt="MIT license"></a>
    <a href="https://github.com/setoya/dsh-panel-updater"><img src="https://img.shields.io/github/stars/setoya/dsh-panel-updater?style=flat-square&logo=github&label=stars&color=7c3aed" alt="GitHub stars"></a>
    <a href="https://dshopen.org/zh/plugins/dsh-panel-updater/"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.polang.workers.dev%2Fbadge%2Fdsh-panel-updater.json&amp;style=flat-square" alt="dshopen plugin market"></a>
  </p>
</div>

> Illustrations are not live status from your machine. Read the [contributing guide](./CONTRIBUTING.en.md), [security policy](./SECURITY.en.md), [MIT license](./LICENSE), and [v1.2.0 release notes](./docs/releases/v1.2.0.md).

`dsh-panel-updater` is a sidebar panel for DeepSeek Harness (DSH). It reads the plugins installed in your profile, compares their versions with npm and the plugin indexes you configure, and handles the parts ordinary updaters often miss: **verified local restore points and automatic recovery**, **required versus optional peer dependencies**, actual **extension load state**, bounded rollback, and a safe way for the updater to update itself.

## What's new in 1.2.0

- **A checksummed restore point before changes.** Eligible npm, npm-alias, and GitHub Release archive installs save installed package files, a per-file SHA-256 manifest, version/source metadata, and package-related profile declaration files before an update or rollback. A successful update can be followed by another later; a failed update first tries to restore the saved point. A local verified-file fallback handles package-manager restore failure and reports when a restart is needed.
- **Restore, restore again, or discard deliberately.** The row shows how many restore points are available. Expand the details to inspect the previous/target version, size, file count, time, status, and declaration snapshots, or save a manual point. Restoring first backs up the current version. Points are verified again before any files are touched; damaged or in-use backups are not silently deleted. Up to eight per plugin are kept, with file-count, per-package, and total-size limits.
- **Local, bounded, and honest about scope.** Restore points live only under `<profile>/dsh-updater-checkpoints`, with credential-bearing source URLs stripped. They do not contain sessions, credentials, plugin data, user documents, or other plugins' packages. They are verified backups, not whole-profile transactions: the file fallback can restore declaration snapshots and may overwrite concurrent edits to those declarations. Local directories, links, Git/URL installs, and the self-updater do not receive restore points.
- **1.1.8 and 1.1.7 remain.** The npm-installed updater can still safely update and reload itself, report real failure and retry, hold or restore a single offered version, and ordinary registry/alias installs still support confirmed arbitrary-version rollback.

![Fictional restore-point panel listing a restorable and a previously restored point](./docs/previews/v1.2.0-restore-points.png)

The preview is a read-only fixture with fictional data. The Chinese [README](./README.md) and [preview gallery](./docs/PREVIEWS.md) include the same illustration.

### 1.1.8: safe self-update

- **The npm-installed updater updates itself.** Discover a newer release, expand its own row and choose **Update and reload**, or enable automatic installation. DSH replaces the package and hot-reloads the new module. The header **Update all** button deliberately excludes the updater itself; use its own action or let the background run update it. Local directories, links, Git checkouts and tarball installs are never overwritten.
- **Success follows the new module across reload.** The old page may lose its response when a new module takes over. A local hand-off in `dsh-updater-self-update.json` records source/target versions and stage so the new instance reports **Updated and running the new version** exactly once.
- **Failure stays honest and usable.** Install errors, rejected activation, and an interruption between phases stay visible with the reason and a **Retry update** entry. The working old process keeps serving. The same failed version is not retried in a tight automatic loop; a manual check, the next scheduled run, or a newer release can try again.
- **The self-update boundary is explicit.** A registry-installed updater can hold one offered release with **Ignore this version** and later **Restore &lt;version&gt;**. It is upgrade-only: it cannot roll back itself, uninstall itself, remount its own extensions, install its own dependencies, or write self rollback history.
- **1.1.7 capabilities remain.** Ordinary npm and npm-alias installs can roll back to any older published bundle version, with search, validation, explicit confirmation, recovery on failure, and a hold on the version just left. The footer reports the version loaded in the current process. When the package on disk has already been upgraded but this process has not loaded it yet, the footer shows both — **Installed vNEW · Running vOLD · restart DSH to load** — instead of reporting the stale running version as the only version.

The images below are read-only fixtures with fictional versions, profile paths and actions. They demonstrate states and entry points; they do not replace the running updater or prove an installation happened on your machine.

![Fictional updater row offering Update and reload and Ignore this version](https://raw.githubusercontent.com/setoya/dsh-panel-updater/v1.1.8/docs/previews/v1.1.8-self-update-offer.png)

See the [preview gallery](./docs/PREVIEWS.md) for the held-version, failed-attempt and successfully-loaded states. The Chinese [README](./README.md) embeds the same four previews.

## Install

```powershell
dsh plugin add dsh-panel-updater
```

You can also search for `dsh-panel-updater` on DSH's Plugins page. Once loaded, a circular-arrow icon appears in the sidebar.

Requires DSH `>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`; supports desktop and web profiles.

## What it does

### See every plugin clearly

- Plugins are grouped into cloud installs and local links. An npm-installed updater appears as a cloud npm plugin and can update itself; a linked or Git checkout stays local and is never overwritten by npm.
- Within a group, attention-worthy rows sort first: failed extensions, available updates, missing dependencies, then aliases that cannot be resolved automatically. Quiet healthy rows stay out of the way.
- The table has four columns only: **name and source**, **extension health**, **version**, and **status**. On a wide pane they align in one row with balanced spacing. On a narrow pane the same data folds into a compact two-line item instead of squeezing or hiding the version and status.
- Status filters are clickable. **All** and **Up to date** are always present; zero-count auxiliary filters disappear until they have something to show. Available filters include update available, problem, unchecked, and ignored.
- Click anywhere on a row, its name, or its chevron to expand details. Descriptions, dependency facts, repair guidance, diagnostics and per-plugin actions live there. There is no separate Actions column and no row full of repeated buttons.

### Update on your terms

- Opening the panel first shows the saved report without blocking. A full silent re-check runs only when there is no report or it is older than five minutes.
- When scheduled background checks are enabled, they run quietly at the chosen interval. With automatic installation enabled, eligible updates are installed in sequence. The npm-installed updater participates in the same transaction; local and Git sources do not.
- To act manually, expand a plugin and choose **Upgrade to this version**, or use **Update all** in the header. Results appear as each operation lands rather than waiting for another check.
- **Batch progress and cooperative stop.** While Update all is running, a banner shows the number of settled items, the plugin currently being processed, and **Stop after current**. The package operation already in flight (including its failure recovery) is never killed; once it finishes or is restored, remaining plugins stay on their old versions and keep their upgrade offers. Start Update all again later to process only what is left.
- **Ignore one offered version** without blocking future releases. The row remains visible as Ignored, is skipped by automatic installation, and offers **Restore &lt;version&gt;** to accept that release again.
- **Roll back ordinary npm or npm-alias installs to any older published bundle version**, including prereleases. Expand a row, open the historical version picker and filter by version if desired. Non-bundle releases are marked unavailable. The confirm button names the chosen version; DSH validates and installs it. On failure the updater tries to restore the previous version. A successful rollback holds the version just left so automatic updates do not immediately reinstall it.
- **Keep and restore verified local checkpoints.** Eligible registry, npm-alias, and GitHub Release archive installs offer **Save restore point** before changes; single, automatic, **Update all** batch, and rollback paths save one too. A failed batch item is restored independently and records its recovery mode, while the remaining items continue. **Restore this version** verifies the backup again, backs up the current version first, reinstalls through DSH, and checks the installed version. A previously restored point remains available for another restore. Deleting a point affects only that local backup.
- **Updated and loaded** is different from “the install request returned”. After an update, rollback, install or uninstall changes the package set, the panel refreshes once after the operation is persisted and no other action is running. Extension repair refreshes only local load state.
- **The updater checks itself.** Only when the package manager identifies it as a registry install can it be replaced by DSH and reloaded. Its own row shows update/reload, retry, ignore/restore and explicit no-rollback boundaries. A local, linked or Git development copy shows a local/custom-install note and is not overwritten even if npm has a newer version.

### Dependencies and extensions: checked and repairable

- Peer dependencies come from each package's own declaration. Required and optional dependencies are separate: a missing optional peer only limits the related extra capability and is not reported as a failure.
- Extension health comes from the loader's actual fiber results. A failed plugin expands into actionable repair steps that re-enable only the extension that failed to load, then verify the resulting load state. This does not reinstall the whole plugin or clear its data.
- Missing dependencies explain the relationship, why the dependency is missing and what it affects. Commands are ready to copy.
- **Install missing dependencies** appears only when the plugin market actually contains the required package. A plain library is not disguised as an installable DSH plugin.

### Move the whole setup to another device

- **Masked sync codes.** A generated `DSHU1-…` code is copied directly to the clipboard. The panel shows a masked code, its character count and copy status rather than spreading the full code across the screen. Paste it on another device to preview plugins and choose which ones to import. No account, cloud drive or intermediate file is involved.
- **Platform-aware selection.** The code records platform declarations. On another platform, incompatible or desktop-only plugins are disabled with a reason instead of being force-installed.
- **Local installs can move too.** For `file:` or `link:` installs the updater resolves a real remote source from the market or repository metadata so the new device can reinstall it. Only entries with no discoverable remote source require manual copying.
- **Optional account snapshot.** A snapshot keyed by account can live in a local DSH sync folder, such as a folder synced by OneDrive or another storage provider. DSH has no built-in cloud configuration store, and the panel does not pretend otherwise.

### Errors are actionable, not just red dots

- Every report identifies the **stage**, the **target** plugin or index, and the **reason**, with expandable raw diagnostics.
- Red means a real blocking problem; amber is a warning that does not necessarily block updates.
- A temporarily unreachable plugin index can fall back to the last successful response and show when that cached data was fetched.
- Entries expose **Retry**, **Retry source**, **Repair**, **Ignore**, or an optional agent hand-off depending on the failure.
- Ignoring a problem persists it in settings so neither the panel nor the sidebar badge keeps nagging. A footer action restores ignored problems immediately without forcing a new check.
- A failed source read can copy a ready-to-use diagnostic prompt for a new DeepSeek conversation covering connectivity, response format, authentication and stale paths.

### Sorting, pagination and background settings

- Sort by priority, name, install time newest-first or oldest-first. Page sizes are 10, 20 and 30. Pagination sits above the footer showing the loaded updater version.
- **Sync & self-check** combines scheduled checking, startup check, automatic installation and sync into one sheet. Each change saves immediately; the host reschedules timers without a restart.
- A completed background pass reschedules the next one whether it succeeded or failed. Timers are replaced, not stacked. Scheduled checks never overlap an in-progress report.

### Uninstall with a deliberate second step

- The single entry point is the red **Uninstall** button in the header. It enters multi-select mode, disables batch updating, and exposes only the selection controls and necessary row information.
- Choose plugins individually or use select-all. **Uninstall selected (N)** requires a second click within five seconds before anything is removed.
- Uninstalls run serially. After the package set changes, the panel refreshes once to reflect persisted state.
- The updater never uninstalls itself. Its row has no usable selection checkbox in batch mode, and the host API rejects the operation.

### Plugin sources and community presets

- The **Plugin sources** sheet shows each configured index, whether it is readable, how many entries it returned, when it was fetched, and whether cached data is in use. Failing sources can be retried or removed with confirmation.
- Add exact `index.json` URLs, GitHub repository URLs, `owner/repo` shorthand, GitHub tree URLs with branch/subdirectory, or several entries separated by whitespace. Bare domains receive `https://`.
- Seven tested `format=1` presets cover dshopen, DSH.SO verified and featured indexes, dsh.market, Awesome DSH Plugin plus a jsDelivr mirror, and DSH Find. Whether a particular plugin appears depends on that index. Large catalogs may take longer on first load.
- Duplicates are removed. Writes go through the plugin market service; failures keep the previous configuration and report the reason. One unreachable or non-`format=1` index does not block the others.

### Theme-aware, with stable status semantics

Surfaces, text, borders and accent colors come from DSH theme tokens with explicit fallbacks. The fallback palette is selected at runtime from the theme's body-text luminance, so dark and light themes both remain readable. Status colors are deliberately fixed: red for errors, amber for warnings, green for healthy or successful states.

### When the host is too old for a release

If a new plugin version requires a newer DSH than the running host, the updater does not attempt installation or count it toward batch updates. It disables that target with an explanation and leaves an amber notice showing required versus current DSH versions. Once the host version changes, or the plugin publishes another release, the candidate is checked again automatically.

### DeepSeek hand-off comes back in sync

Agent actions such as installing a dependency or diagnosing a source run outside the panel. Reopening the panel after a report is older than five minutes triggers a silent re-check, and **Check now** refreshes immediately. The copied prompt includes this hand-back reminder.

## Interface overview

| Area | Purpose |
|---|---|
| Header | Title, last check time, Sync & self-check, Plugin sources, Check now |
| Filters and toolbar | Clickable status categories with counts; sort, page size, Update all, batch Uninstall |
| Plugin table | Cloud and local groups; four read-only columns, with all actions in each row's expanded detail |
| Sync & self-check sheet | Background checking switches, interval, startup check, automatic installation, sync codes and account snapshots |
| Plugin sources sheet | Configured sources with health, multi-address input, seven community presets |
| Problems area | Red problems and amber notices with stage, target, reason, diagnostics and ignore controls |

## Settings

Settings live in `<profile>/dsh-updater.settings.json` and save as you change them.

| Setting | Behavior | Default |
|---|---|---|
| Check at interval | When off, check only when opening the panel or pressing Check now | On |
| Interval | 15 / 30 / 60 / 120 / 240 / 480 / 720 minutes | 120 minutes |
| Check once at startup | Runs after DSH starts when scheduled checking is enabled | On |
| Automatically install new versions | Query only when off; when on, also updates the npm-installed updater itself, never local/Git sources | On |
| Ignored problems | Persisted separately; restore all from the footer | Empty |
| Held plugin versions | Skips only the named `plugin@version`; restore from that plugin's detail | Empty |

Stored keys: `autoCheck`, `autoUpdate`, `checkOnStartup`, `intervalMinutes`, `ignored`, and `ignoredVersions`.

## Privacy and security

- Every HTTP route requires DSH's browser session through `ctx.connection.admit`, including cookie, Host and Origin checks. An unauthenticated request receives `401`; a cross-site or DNS-rebound Host receives `403`. Loopback alone is never treated as authentication.
- With no `connection` service in the current profile, routes fail closed with `503`; there is no unauthenticated fallback.
- Network access is limited to npm, GitHub release lookup/trusted release assets, and plugin index URLs you configure. There is no telemetry.
- Opening a local path is restricted to the current profile, DSH home, and the actual local `file:`/`link:` install location. Paths must pass the allowlist; network-share paths are rejected.
- Sync codes travel directly between your devices and are not uploaded. Account snapshots stay local; using a synced folder is your choice.
- `<profile>/dsh-updater-history.json` stores only plugin name, versions, time, operation type and outcome — no download URLs, credentials or account data.
- `<profile>/dsh-updater-checkpoints` contains installed package files, SHA-256 manifests, sanitized version/source metadata, and snapshots of the involved profile declaration files (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `cordis.yml`, `cordis.patch.yml`). Credentials in source URLs are stripped. Nothing is uploaded. Defaults bound a plugin to eight points, one package to 256 MiB, all points to 512 MiB, and per-package backup enumeration to 30,000 files.
- `<profile>/dsh-updater-self-update.json` stores only source/target versions, timestamps, phase, reported activation result and a truncated error explanation. It contains no download URL, token, secret, or source path. The updater does not record rollback history for itself.
- Please report suspected vulnerabilities privately according to [SECURITY.en.md](./SECURITY.en.md). Never include live credentials or private machine data in a public issue.

## Compatibility

- **DSH:** `>=0.2.2-rc.1 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0-0`. The same range is declared in `engines.dsh`, `dsh.engines.dsh`, and `dsh.compatibility.dsh`.
- **Profiles:** `desktop` and `web`.
- **Runtime:** Node.js 20+; the panel follows the host's theme and authenticated connection service.

## Known limitations and boundaries

- **npm aliases** are queried and installed by their real package name while preserving the alias installation form.
- **Local directories and links** can follow a GitHub Release when their manifest points to a repository with a published release `.tgz`. Without a release they remain “local install, no source to pull”.
- **Anonymous GitHub API limits** can apply. When the API is exhausted the updater reads the public releases page instead; if both fail it says the lookup is rate-limited and retries later.
- **Host-shipped bundles** such as `@deepseek-ai/*` do not belong in the updater table; they ship with DSH.
- **Plain libraries** cannot be installed as DSH plugins; the updater provides a copyable command instead.
- **Account snapshots are not cloud sync.** DSH has no cloud configuration storage. Use a sync code or place the local snapshot in a folder you synchronize yourself.
- **Rollback boundaries:** ordinary registry and npm-alias installs can choose any earlier published DSH bundle visible on npm. GitHub release assets, directories and Git installs have no npm version history to roll back through. Install/uninstall alone is not a rollback. A changed installation source does not reuse stale update history.
- **Restore points are not system snapshots:** only ordinary npm, npm-alias, and Release archive packages are eligible, subject to size, count, and retention bounds. DSH's package manager remains the primary path for changing a package. Verified file fallback is used only after package-manager recovery fails; it can restore declaration files and overwrite concurrent edits to those same declarations, but does not restore other plugins, sessions, credentials, or plugin runtime data. A result that needs a restart stays visible. Points marked `needs-recovery` are protected from automatic rotation.
- **Self-update is forward-only:** an npm-installed updater may replace itself via DSH and can hold/restore an offered release, but cannot roll back, uninstall, remount or install dependencies for itself. Local, linked, Git and `.tgz` installations are never auto-replaced. A failed version stays visible with a bounded retry path rather than silently becoming “up to date”.

## Contributing and license

Contributions are welcome. Read [CONTRIBUTING.en.md](./CONTRIBUTING.en.md) before opening an issue or pull request. For security reports use [SECURITY.en.md](./SECURITY.en.md), not a public issue. The primary documentation is also available in [简体中文](./README.md).

Released under the [MIT License](./LICENSE).
