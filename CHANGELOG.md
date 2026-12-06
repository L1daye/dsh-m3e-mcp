# Changelog

## [0.5.4] - 2026-12-06

### Added

- Per-conversation M3E tool surface: `m3e_status`, `m3e_surface`, the composer chip and `/m3e on|off|status` now operate only on the current conversation.
- README quick start, configuration, limitations and support sections.
- MIT `LICENSE` file.

### Changed

- Per-session switch state now lives in `<DSH_HOME>/plugins-data/m3e/sessions.json`; new conversations default to off. The old global `bridge.json` surface is no longer used.
- Studio package description synced to the current 379-file / about 8.5 MB copy.

### Fixed

- No separate bug fixes in this release.
