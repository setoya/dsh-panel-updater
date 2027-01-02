# Contributing

**English** · [简体中文](./CONTRIBUTING.md) · [Project home](./README.en.md)

Thanks for helping improve `dsh-panel-updater`, a DeepSeek Harness (DSH) sidebar plugin updater. It checks installed plugins, reports dependency and extension health, and performs updates, rollbacks, repairs, uninstalls and device sync within explicit safety boundaries.

## Before opening an issue or PR

- Search [existing issues](https://github.com/setoya/dsh-panel-updater/issues) and pull requests first.
- Bug reports should include the updater version, DSH version, OS, reproduction steps, actual result and expected result. Remove cookies, tokens, sync codes, account snapshots, private source URLs, absolute profile paths and usernames from logs.
- Report exploitable vulnerabilities privately as described in [SECURITY.en.md](./SECURITY.en.md), not in a public issue.
- By contributing, you agree that your changes are licensed under the repository's [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE). Be respectful and keep discussion constructive.

## Development

You need Node.js 20+ and the relevant DSH desktop or web build for runtime testing. The host entry is `lib/index.js` (a composition root), with domain logic in `lib/*.js`. Browser sources live in `src/client/*.js`; the root `client.js` is a generated single-file artifact assembled by `tools/build-client.mjs` and must not be edited by hand. Avoid adding runtime dependencies; the project currently has none. See the [architecture map](./docs/ARCHITECTURE.md) for module and state ownership.

```powershell
git clone https://github.com/setoya/dsh-panel-updater.git
Set-Location dsh-panel-updater
node tools/build-client.mjs   # regenerate client.js after editing src/client
npm run check                 # architecture, exports, routes, import graph and bundle freshness
npm test                      # backend, restore points, security, compatibility, client and theme suites
npm pack --dry-run            # inspect the publish file list
```

Test installs, uninstalls, rollbacks and self-updates in a separate test profile or a backed-up environment, not a production profile you cannot restore. Build a tarball with `npm pack` for installation tests. A source checkout is not a registry install and must stay read-only with respect to self-update.

Screenshots should show real output or a clearly labelled read-only fixture with fictional package data. Never publish personal paths, cookies, tokens or private source indexes.

## Engineering expectations

- Keep `lib/index.js` as the public export surface. Put host APIs, settings, network and update/restore transactions in the appropriate `lib/*.js` domain module (routes in `routes.js`, concurrency/queues in `activation.js`, restore points in `restore.js` and the standalone `checkpoints.js`). Keep sidebar sources in `src/client/*.js`; regenerate root `client.js` with the build script instead of editing it. Do not delete features or skip ownership boundaries just to shorten a file.
- Every new or changed HTTP route must keep DSH's `ctx.connection.admit` session check. Do not substitute a loopback-only check or add an unauthenticated fallback.
- Preserve the directory allowlist, rejection of network-share paths, local-only sync transfer, bounded downloads and trusted-source rules.
- Self-update is limited to package-manager-recognized registry installs. Never overwrite local directories, links or Git checkout files, write self rollback history, uninstall the updater through its own panel, or tightly retry the same failed release.
- Uninstall, rollback, replacement and self-update flows need explicit confirmation where applicable, recovery on failure, actual installed-version verification and honest error reporting. A request returning success is not proof that the host loaded the new version.
- The main table has four columns only — name/source, extension health, version and status. Per-plugin actions belong in the expanded detail. Preserve readable narrow layouts and both dark and light themes.
- Update Chinese and English user-facing strings together. Keep README files, previews and release notes consistent with actual behavior. All contributed preview data must be fictional or sanitized.
- Never commit `.tgz` artifacts, `node_modules`, logs, caches, absolute personal paths, npm tokens, OTPs or GitHub credentials.

## Pull requests

Keep each PR focused. State what changed and why, list user-visible effects, and explain how success, failure and recovery paths were verified. Separate fixture-only checks from tests in an isolated DSH profile. Interface changes need before/after screenshots.

Do not bump release versions, move release tags, publish to npm or create releases in a contribution PR; maintainers coordinate versions, checksums, documentation and release assets together.
