# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-04

### Added

- MIT `LICENSE`, `SECURITY.md` and this changelog.
- Offline unit tests (`test/bridge.test.mjs`, 11 cases) that run without
  Android, nsenter or the DSH runtime by mocking the shell executor surface.
- GitHub Actions CI (Node 20/22: syntax check, tests, bundle-manifest check).
- Dependency-free icon generator (`tools/make-icon.mjs`) and a raster
  `assets/icon-180.png` for plugin-market listings.
- Complete npm metadata: `license`, `author`, `homepage`, `repository`,
  `bugs`, `engines`, `scripts`, topic keywords, and the explicit
  "DSH for Android" positioning.

### Changed

- `package.json` description now states the plugin is a DSH for Android plugin
  and names the supported root solutions (KernelSU / Magisk).
- `files` whitelist includes the license, changelog and raster icon.

## [0.1.0] - 2026-12-04

### Added

- First release. Wraps `ctx.shell.execute` so the model's built-in `bash` tool
  runs on the Android host through `nsenter -t <pid> -m -- /system/bin/sh`,
  keeping the container's output/timeout/truncation/background behaviour.
- `android_bash` and `container_bash` tools for explicit routing.
- System-prompt section describing the two environments.
- Workdir fallback (`warn` / `fail`), `onlyFullAccess` sandbox gate, nsenter
  auto-detection, and idempotent hot reload (`Symbol.for` guard / exact
  restore on dispose).
