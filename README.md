# dsh-m3e-mcp — a DSH bridge for the official @m3e/mcp

English · [简体中文](README.zh-CN.md)

[![npm](https://img.shields.io/npm/v/dsh-m3e-mcp.svg)](https://www.npmjs.com/package/dsh-m3e-mcp) [![GitHub](https://img.shields.io/badge/source-GitHub-181717?logo=github)](https://github.com/L1daye/dsh-m3e-mcp)

Bridges the six tools of the official [`@m3e/mcp`](https://github.com/matraic/m3e/tree/main/packages/mcp) catalog server into DeepSeek Harness, behind a per-conversation two-position switch. Turn it on in one conversation and those tools appear there — not in every other conversation.

![Six pages of M3E Studio — shapes, colour, motion, components, type, contrast — with the exported brief JSON always on the right](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/studio-views.jpg)

## Contents

- [Quick Start](#quick-start)
- [What it does](#what-it-does)
- [Install](#install)
- [Usage](#usage)
- [Configuration](#configuration)
- [Studio](#studio)
- [How it works](#how-it-works)
- [Limitations / non-goals](#limitations--non-goals)
- [Development](#development)
- [Support](#support)
- [License](#license)

## Quick Start

**Prerequisites**

- DeepSeek Harness `>= 0.3.0-rc.2`
- Node.js `>= 22`
- `@m3e/mcp` 2.15.1 — installed automatically as a dependency of this plugin

**1. Install the plugin into a DSH profile**

```powershell
dsh plugin --profile desktop add dsh-m3e-mcp
```

Or use **Plugins → Add plugin** in the desktop UI. Restart DSH after the install completes.

**2. Open a conversation and turn it on**

Find the `m3e` chip left of the composer, open its menu, and choose **开启** (on). A new conversation starts off; turning it on in one conversation does not affect any other conversation.

**3. Verify**

```powershell
/m3e status
```

You should see:

```text
m3e: running — 6/6 tools · surface on in this session · cli 2.15.1 (package)
```

That is the whole loop: install once, then switch the catalog on only in the conversations that need it.

## What it does

- **Six catalog tools** — `list_components`, `get_component`, `search_components`, `get_usage_example`, `get_react_wrapper`, `list_css_properties`
- **Two control tools** — `m3e_status` (read-only health check) and `m3e_surface` (the per-conversation switch, available while the conversation is on)
- **Per-conversation state** — every session has its own switch; enabling one session never leaks tools into another
- **Zero idle MCP process** — the child process stops when the last enabled conversation switches off or closes
- **Studio included** — a trimmed M3E Studio ships in `studio/` and is served at `http://127.0.0.1:4317/`

## Install

### Install from npm or the DSH plugin manager

```powershell
dsh plugin --profile desktop add dsh-m3e-mcp
```

`@m3e/mcp` is a dependency of this plugin, so installing the plugin installs it too — no `npm i -g` needed. The package also carries a trimmed copy of M3E Studio, so there is nothing else to clone.

If you install with `npm i dsh-m3e-mcp` directly, npm only places the package in the current workspace; add `dsh-m3e-mcp` to your DSH profile's `dependencies` and `dsh.profile.bundles` yourself so DSH loads it.

### Work on the plugin locally

```powershell
dsh plugin --profile desktop add link:E:\test\dsh-m3e-mcp
```

With a `link:` install, the profile's package manager does not install the linked package's dependencies — run `npm install` once inside the plugin directory first. Installing from a tarball or the registry handles this for you.

> **Slow registry:** installing the dependency tree pulls about 109 packages (about 62 MB) from npm. If that is slow or blocked, switch the registry first:
> `npm config set registry https://registry.npmmirror.com` (or per command: `npm i --registry=https://registry.npmmirror.com`).
> Network access is needed at install time, and at run time only when you ask for it: `/m3e update` or the chip's "check for updates" queries npmmirror, then npmjs. Every other path stays offline — the plugin spawns a local CLI and touches no GitHub, no CDN.

### How the CLI is resolved

The CLI is looked up along four paths, in priority order:

1. `config.cli` — pinned explicitly, always first (a bad path reports an error instead of being silently overridden)
2. the bundled `@m3e/mcp` — `require.resolve` walks up from the package directory, covering both npm nesting and pnpm hoisting
3. the npm global directory `%APPDATA%\npm\node_modules` — still valid for `npm i -g` veterans
4. `npm_config_prefix` — for anyone who changed `--prefix`

The bundled copy always outranks the global one: which version runs is decided by the plugin's own `package-lock.json`, not by whatever the user happens to have installed globally. The global copy is not removed, just demoted to a fallback; when both exist, `m3e_status` adds an `also on disk（未使用）` line, and if that idle copy is actually newer it is tagged `（比在用的新）`. Those two strings are literal output and are not translated.

Two hard gates: the host Node must be >= 22, and the resolved `@m3e/mcp` must be >= 2.13.8. When either fails, `startClient` refuses and says why, and `m3e_status` surfaces `nodeSupported` / `cliOutdated` — no guessing at a process that will not start. When none of the four paths hit, it lists which ones it checked.

## Usage

### The composer chip

The chip left of the composer is the primary control:

- **关闭** — removes all `mcp__m3e__*` tools from this conversation; the child process stops if no other conversation has it on.
- **开启** — starts `@m3e/mcp` (on first use) and makes the six catalog tools plus `m3e_status` / `m3e_surface` visible in this conversation.
- **自检** — calls `list_components` once and reports the phase and elapsed time.
- **检查更新** — queries the registry; the only action that goes online.
- **打开 Studio** — probes `127.0.0.1:4317` and opens it, starting the bundled Studio if needed.

The `6/6` on the chip is the number of tools visible in the current conversation. A new conversation starts off; turning it on in one conversation never adds tools to another.

![The m3e chip left of the composer with its menu open: off / on / self-check / check for updates / open Studio](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/chip-menu.png)

### Commands

| Command | What it does |
|---|---|
| `/m3e on` | Turn the catalog on in this conversation |
| `/m3e off` | Turn it off in this conversation |
| `/m3e status` | Show this conversation's switch position and tool counts |
| `/m3e selfcheck` | Call `list_components` once and report the result |
| `/m3e update` | Check the registry for a newer `@m3e/mcp` |
| `/m3e studio` | Probe and open the bundled Studio |

Expected output for the two checks:

```text
/m3e status
m3e: running — 6/6 tools · surface on in this session · cli 2.15.1 (package)

/m3e selfcheck
m3e self-check (call, 2ms): ok — 6 tools, list_components answered
```

### Tools exposed to the model

When the conversation is on, the model sees these tool names:

| Tool | Purpose |
|---|---|
| `mcp__m3e__list_components` | List the component catalog |
| `mcp__m3e__get_component` | Read one component's documentation |
| `mcp__m3e__search_components` | Search the catalog |
| `mcp__m3e__get_usage_example` | Read a component's usage example |
| `mcp__m3e__get_react_wrapper` | Read the React wrapper form |
| `mcp__m3e__list_css_properties` | List component-level CSS variables |
| `m3e_status` | Read bridge health and switch state |
| `m3e_surface` | Read or switch this conversation's surface |

## Configuration

The plugin reads its options from the `m3e-mcp-host` row in `cordis.patch.yml`:

| Option | Default | Description |
|---|---|---|
| `cli` | auto | Explicit `@m3e/mcp/dist/cli.js` path; skips the four-route lookup |
| `initTimeoutMs` | `20000` | MCP initialize timeout |
| `listTimeoutMs` | `30000` | `tools/list` timeout |
| `callTimeoutMs` | `120000` | One `tools/call` timeout |
| `autoReconnect` | `true` | Retry after unexpected child exit: 1s / 4s / 9s, at most three times in 60s |
| `studioUrl` | `http://127.0.0.1:4317/` | Studio probe target |
| `studioAutostart` | `true` | Start the bundled Studio when the plugin loads; `false` means probe-only |
| `studioDir` | bundled `studio/` | External Studio source directory; must contain `dev/serve.mjs` |
| `studioStartTimeoutMs` | `15000` | How long to wait for Studio to answer |

The full patch, including test-only `reconnectDelaysMs`, lives in [`cordis.patch.yml`](https://github.com/L1daye/dsh-m3e-mcp/blob/main/cordis.patch.yml).

## Studio

Studio **ships inside the package**: a static site cut from `m3e-studio` (about 8.5 MB), so installing the plugin is enough — no second clone. It **starts with the plugin** (`studioAutostart`, on by default): on load the plugin probes, spawns what is missing, and stops it when DSH shuts down — no manual `npm run studio` after a reboot. A server that already answers is adopted rather than duplicated.

- Directory priority: `studioDir` setting → bundled `studio/` → a `m3e-studio` checkout beside the plugin (development)
- The bundled copy is served by `host/studio-serve.mjs`; external directories use their own `dev/serve.mjs`
- The bundled copy has no "bake silhouettes" button: that writes to disk and the package directory may be read-only. Re-baking is a development-time job; the result ships with the package
- The bridge never proxies Studio and never reads its source

## How it works

The plugin is a small MCP bridge:

```text
DSH session (on) ──► host/index.js ──► @m3e/mcp/dist/cli.js (stdio)
       │                  │
       │                  ├─ tools/list ──► mcp__m3e__* registrations (scoped to this session)
       │                  └─ Studio probe/spawn ──► host/studio-serve.mjs ──► studio/
       │
       └─ client.js (composer chip) ── POST /m3e/api/surface {sessionId, surface}
```

Each session's switch is stored in `<DSH_HOME>/plugins-data/m3e/sessions.json`. All tools (the two own tools and the MCP catalog tools) are registered in the plugin's `AgentToolRegistry`, which is included once in `ctx.tools`; `set(agent, names)` is called for each live Agent and whenever a switch changes, so an Agent only ever sees its own conversation's tools. There is one MCP child for the process, shared by any conversations that are on; it stops when the last one turns off or is disposed.

![Two rows of six phone music-player screens: A on top, designed by the model alone; B below, implemented from the brief; each row shows library, now playing and queue](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/demo-compare.jpg?v=2)

A small comparison of the two workflows: the top row is what a model produces from the same prompt without a brief; the bottom row uses a brief exported from Studio. The difference is not only colour: the brief carries shape, type, hierarchy and component choices that the model would otherwise make independently.

## Limitations / non-goals

- This is a catalog bridge, not a code generator. It exposes `@m3e/mcp`'s lookup tools; it does not generate pages, components or application code.
- It does not proxy, modify or render Studio content. Studio is a separate static site served on port 4317.
- It does not run background network checks. Only `/m3e update` and the chip's "check for updates" go online.
- The bundled Studio is read-only and has no `/bake` endpoint. Re-baking silhouettes happens in the `m3e-studio` development checkout.

## Development

Architecture notes, local setup, tests and release checks live in [`AGENTS.md`](https://github.com/L1daye/dsh-m3e-mcp/blob/main/AGENTS.md). The quick checks are:

```powershell
npm test          # CLI resolution + session-state units
npm run probe     # full bridge probe, no DSH restart
npm run check-version
```

## Support

Open an issue at [github.com/L1daye/dsh-m3e-mcp/issues](https://github.com/L1daye/dsh-m3e-mcp/issues) with the output of `/m3e status` and the steps that reproduce the problem.

## License

MIT. See [LICENSE](LICENSE).
