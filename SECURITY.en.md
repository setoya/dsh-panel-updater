# Security Policy

**English** · [简体中文](./SECURITY.md) · [Project home](./README.en.md)

We take the security of `dsh-panel-updater` and its users' local environments seriously. Thank you for reporting issues responsibly.

## Supported versions

| Version | Receives security fixes |
|---|---|
| 1.2.x | Yes; fixes ship in the latest 1.2.x release |
| 1.1.x and earlier | Not maintained separately; upgrade to the latest release and retest |

Please reproduce against the latest available release or `main`, and include the updater version, DSH version and platform.

## Report a vulnerability privately

**Do not disclose exploitation details in a public issue, discussion or screenshot.**

Use GitHub's private vulnerability reporting form: [Report a vulnerability](https://github.com/setoya/dsh-panel-updater/security/advisories/new).

Please include the affected updater version or commit, DSH version, OS and installation type; the affected route or flow and required preconditions; minimal reproduction or an isolated proof of concept; actual versus expected impact; and sanitized logs or screenshots if useful.

Never send npm tokens, GitHub credentials, cookies, real sync codes containing private data, account snapshots, private source contents or unrelated local files. Redact before sharing anything publicly.

Maintainers will acknowledge reports as soon as practical, normally within seven days, and coordinate remediation, verification and disclosure with the reporter. This is a source-available community project under the MIT + NO CLAUDE License (MITNC-1.0), not an OSI-approved open-source license, and it has no bug bounty. Allow reasonable time for a fix before publishing exploitation details or testing against real users.

## In scope

- Authentication or cross-origin enforcement bypass in the updater's HTTP routes or configuration changes;
- Bypass of directory, path, source, download or package validation that exposes local files or permits unexpected writes or execution, including bypass of request-body or download size limits;
- Code execution, credential exposure or boundary violations through plugin indexes, release assets, sync codes or account snapshots;
- Bypass of rollback, uninstall, repair or self-update guards, including overwriting local or Git sources, writing self rollback history, or reporting a failed activation as successful;
- Disclosure of secrets or sensitive paths through hand-off/history files, or a self-update failure that causes a tight reinstall loop or permanently blocks ordinary updates.

## Usually out of scope

- Vulnerabilities in DSH itself, Electron, Node.js, npm, GitHub or third-party sites; report those upstream;
- Third-party plugins or the contents of community plugin indexes; report those to their maintainers;
- An attacker who already has the same user's local privileges and can directly modify the profile, source files or local storage;
- Hardening suggestions without a concrete impact or reproduction, scanner output without a reproducible path, and social engineering.

## Security model at a glance

- Routes rely on DSH `connection.admit` request and session checks; without `connection` there is no unauthenticated fallback.
- Local-directory access uses an allowlist and rejects network-share paths. Sync codes are generated and imported locally and are never uploaded.
- Install specs and sync-code imports accept only supported sources, rejecting local paths, URL userinfo, unsafe schemes and credential-bearing query/fragment parts; account-snapshot exports and previews omit credentials.
- API request bodies are capped at 512 KiB. GitHub Release downloads are limited to HTTPS hosts on GitHub, at most five redirects, with an 80 MiB limit checked against both the declared size and bytes actually read.
- Settings and state files use a temporary file plus an atomic replace; history, the self-update hand-off and account snapshots keep a `.bak` and fall back when the primary is damaged (settings have no backup fallback).
- A restore point covers the target plugin package and the declaration files for that operation, not the whole profile or system snapshot. Digests are verified before restore; cleanup protects points marked `needs-recovery` and the current target, and refuses to create a new point when space is insufficient.
- Rollback is limited to recognized DSH bundle versions, attempts to restore the previous version on failure, and holds the version just left to avoid immediate automatic reinstall.
- Self-update is limited to registry installations recognized by the package manager. DSH performs the package replacement and reload. Failure keeps the working process and reports the reason; local directories, links and Git checkouts are never overwritten.
- Update history and the self-update hand-off retain only the version, stage and outcome needed to explain what happened, never credentials, token values or download URLs.

See the [Chinese security policy](./SECURITY.md) for the primary detailed version and the [English README](./README.en.md#privacy-and-security) for user-facing protections.
