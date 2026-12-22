# Changelog

## [0.5.6] - 2026-12-22

### Changed

- Bundled `@m3e/mcp` dependency updated from `2.13.8` to `2.15.1` (with `@m3e/web` 2.15.1); the 2.15.1 server reports its version from package metadata.

### Fixed

- `m3e_surface` no longer returns `value is not lossless JSON`: the success result no longer carries an `error: undefined` own property (DSH's `snapshotJsonValue` rejects any object with an undefined-valued property, so the switch appeared to fail although its side effect had applied).

## [0.5.5] - 2026-12-15

### Changed

- Adapted to DeepSeek Harness 0.3.0-rc.2: per-conversation tool visibility now uses an `AgentToolRegistry` included once in `ctx.tools` (`set(agent, names)` on agent lifecycle changes and surface switches) instead of the removed `register(tool, { when })` option.
- `engines.dsh` raised to `>=0.3.0-rc.2` to match the actual API requirement.
- The probe now exercises the 0.3.0 tools contract and verifies an off conversation sees no plugin tools.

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
