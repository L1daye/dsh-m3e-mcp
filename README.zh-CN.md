# dsh-m3e-mcp — 官方 @m3e/mcp 的 DSH 桥

[English](README.md) · 简体中文

[![npm](https://img.shields.io/npm/v/dsh-m3e-mcp.svg)](https://www.npmjs.com/package/dsh-m3e-mcp) [![GitHub](https://img.shields.io/badge/source-GitHub-181717?logo=github)](https://github.com/L1daye/dsh-m3e-mcp)

把官方编目服务器 [`@m3e/mcp`](https://github.com/matraic/m3e/tree/main/packages/mcp) 的六个工具桥进 DeepSeek Harness，并给一个**按会话隔离**的两档开关。在一个会话里开启，只在这个会话里出现工具，不会污染别的会话。

![M3E Studio 的六个页面：形状、配色、动效、组件、字体、对比度，右栏始终是导出的 brief JSON](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/studio-views.jpg)

## 目录

- [快速开始](#快速开始)
- [它能做什么](#它能做什么)
- [安装](#安装)
- [使用](#使用)
- [配置](#配置)
- [Studio](#studio)
- [工作原理](#工作原理)
- [限制与非目标](#限制与非目标)
- [开发](#开发)
- [支持](#支持)
- [License](#license)

## 快速开始

**前置条件**

- DeepSeek Harness `>= 0.3.0-rc.2`
- Node.js `>= 22`
- `@m3e/mcp` 2.15.1 —— 会作为本插件的 dependency 自动安装

**1. 装进 DSH profile**

```powershell
dsh plugin --profile desktop add dsh-m3e-mcp
```

也可以在桌面端 **Plugins → Add plugin** 里安装。安装完成后重启 DSH。

**2. 打开一个会话，开启开关**

找到输入框左侧的 `m3e` chip，展开菜单，选择 **开启**。新会话默认关闭；在一个会话里开启，不会影响其他会话。

**3. 验证**

```powershell
/m3e status
```

应看到：

```text
m3e: running — 6/6 tools · surface on in this session · cli 2.15.1 (package)
```

整个流程就是：安装一次，之后只在需要的会话里打开目录。

## 它能做什么

- **六个编目工具** —— `list_components`、`get_component`、`search_components`、`get_usage_example`、`get_react_wrapper`、`list_css_properties`
- **两个控制工具** —— `m3e_status`（只读体检）和 `m3e_surface`（按会话开关；会话开启时可用）
- **按会话隔离** —— 每个会话有自己的开关；一个会话开启不会把工具泄漏到另一个会话
- **不留下空转进程** —— 最后一个开启的会话关闭或释放后，MCP 子进程停止
- **随包带 Studio** —— 裁剪过的 M3E Studio 放在 `studio/`，由 `http://127.0.0.1:4317/` 提供

## 安装

### 从 npm 或 DSH 插件管理器安装

```powershell
dsh plugin --profile desktop add dsh-m3e-mcp
```

`@m3e/mcp` 是这个插件自己的 dependency，**装插件就把它一起装下来，不用再 `npm i -g`**。包里还带了一份裁剪过的 M3E Studio，装完就有，不用另外 clone。

如果你直接用 `npm i dsh-m3e-mcp` 安装，npm 只会把包装进当前工作目录；还需要把 `dsh-m3e-mcp` 加进 DSH profile 的 `dependencies` 和 `dsh.profile.bundles`，DSH 才会加载它。

### 开发态修改插件

```powershell
dsh plugin --profile desktop add link:E:\test\dsh-m3e-mcp
```

用 `link:` 挂开发目录时，profile 那侧的包管理器不会替你装被链对象的依赖 —— 先在插件目录跑一次 `npm install`。从 tarball / registry 安装的话 npm 会自己装好，这一步可以跳过。

> **国内网络**：安装依赖树会从 npm 源拉约 109 个包（约 62 MB），慢或不通时先把源换成国内镜像：
> `npm config set registry https://registry.npmmirror.com`（或单次 `npm i --registry=https://registry.npmmirror.com`）。
> 安装期需要网络；运行期只有你主动敲 `/m3e update` 或点「检查更新」才联网（先查 npmmirror，失败再查 npmjs）。其余路径全程离线——插件只 spawn 本地 CLI，不访问 GitHub，也不访问任何 CDN。

### CLI 的查找顺序

CLI 按四条路找，顺序即优先级：

1. `config.cli` —— 显式写死，永远第一（写错了就报错，不会被别的路悄悄顶掉）
2. 插件自带的 `@m3e/mcp` —— `require.resolve` 从包目录往上走，覆盖 npm 嵌套落点与 pnpm 提升两种
3. npm 全局目录 `%APPDATA%\npm\node_modules` —— `npm i -g` 的老用户仍然算数
4. `npm_config_prefix` —— 换过 `--prefix` 的人

自带那份永远排在全局前面：跑哪一版由插件的 `package-lock.json` 决定，不被用户碰巧全局装了什么牵着走。全局那份不会消失，只是降级成兜底；两份同时存在时 `m3e_status` 会多一行 `also on disk（未使用）`，如果闲置那份反而更新，会在后面标一个 `（比在用的新）`。这两串是写死的输出，不随界面语言翻译。

两道硬门槛：Host 的 Node 必须 >= 22，解析到的 `@m3e/mcp` 必须 >= 2.13.8。不满足时 `startClient` 直接拒绝并说明原因，`m3e_status` 里 `nodeSupported` / `cliOutdated` 会亮出来——不会让你对着一个起不来的进程猜。四者都不中时它会明说查过哪几处。

## 使用

### 输入框左侧的 chip

chip 是主要控制入口：

- **关闭** —— 从当前会话移除所有 `mcp__m3e__*` 工具；没有其他会话开启时子进程停掉。
- **开启** —— 首次使用时启动 `@m3e/mcp`，并在当前会话显示六个编目工具与 `m3e_status` / `m3e_surface`。
- **自检** —— 真的调一次 `list_components`，报出阶段与耗时。
- **检查更新** —— 查询 registry，是唯一会联网的动作。
- **打开 Studio** —— 探活 `127.0.0.1:4317`，必要时启动随包 Studio 并打开。

chip 上的 `6/6` 是**当前会话**可见的工具数。新会话默认关闭；在一个会话里开启不会影响任何其他会话。

![输入框左侧的 m3e chip 展开后的菜单：关闭 / 开启 / 自检 / 检查更新 / 打开 Studio](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/chip-menu.png)

### 命令

| 命令 | 作用 |
|---|---|
| `/m3e on` | 在当前会话开启目录 |
| `/m3e off` | 在当前会话关闭目录 |
| `/m3e status` | 查看当前会话的开关和工具数 |
| `/m3e selfcheck` | 调一次 `list_components` 并报结果 |
| `/m3e update` | 查询是否有更新的 `@m3e/mcp` |
| `/m3e studio` | 探活并打开随包 Studio |

两个检查的预期输出：

```text
/m3e status
m3e: running — 6/6 tools · surface on in this session · cli 2.15.1 (package)

/m3e selfcheck
m3e self-check (call, 2ms): ok — 6 tools, list_components answered
```

### 模型可见的工具

会话开启时，模型能看到这些工具名：

| 工具 | 用途 |
|---|---|
| `mcp__m3e__list_components` | 列出组件目录 |
| `mcp__m3e__get_component` | 读取单个组件文档 |
| `mcp__m3e__search_components` | 搜索目录 |
| `mcp__m3e__get_usage_example` | 读取组件用法示例 |
| `mcp__m3e__get_react_wrapper` | 读取 React wrapper 写法 |
| `mcp__m3e__list_css_properties` | 列出组件级 CSS 变量 |
| `m3e_status` | 查看桥的健康状态和开关 |
| `m3e_surface` | 读取或切换当前会话的开关 |

## 配置

插件从 `cordis.patch.yml` 的 `m3e-mcp-host` 行读取配置：

| 选项 | 默认值 | 说明 |
|---|---|---|
| `cli` | 自动 | 显式指定 `@m3e/mcp/dist/cli.js`，跳过四路查找 |
| `initTimeoutMs` | `20000` | MCP initialize 超时 |
| `listTimeoutMs` | `30000` | `tools/list` 超时 |
| `callTimeoutMs` | `120000` | 单次 `tools/call` 超时 |
| `autoReconnect` | `true` | 子进程意外退出后按 1s / 4s / 9s 重试，60 秒内最多三次 |
| `studioUrl` | `http://127.0.0.1:4317/` | Studio 探活地址 |
| `studioAutostart` | `true` | 插件加载时启动随包 Studio；`false` 表示只探活 |
| `studioDir` | 包内 `studio/` | 外部 Studio 源码目录；必须含 `dev/serve.mjs` |
| `studioStartTimeoutMs` | `15000` | 等待 Studio 应答的上限 |

完整 patch（含仅测试用的 `reconnectDelaysMs`）见 [`cordis.patch.yml`](https://github.com/L1daye/dsh-m3e-mcp/blob/main/cordis.patch.yml)。

## Studio

Studio **随包发**：插件里带了一份从 `m3e-studio` 裁出来的静态站（约 8.5 MB），装完插件就有，不用另外 clone 一个仓库。它会**跟着插件一起启动**（`studioAutostart`，默认开）：插件加载时先探活，没起就 spawn，DSH 关掉时收掉——所以重启电脑之后不用再手动 `npm run studio`。探活可达时不会起第二个（沿用已在跑的那个）。

- 目录优先级：`studioDir` 配置 → 包内 `studio/` → 插件旁边的 `m3e-studio`（开发态）
- 包内那份由 `host/studio-serve.mjs` 提供，外部目录走各自的 `dev/serve.mjs`
- 包内那份**没有「固化剪影」按钮**：它要写盘，而包目录可能只读。重新固化是开发态的事，结果随包发
- 桥不代理 Studio、也不读它的源码

## 工作原理

插件是一层很小的 MCP 桥：

```text
DSH 会话（开启）──► host/index.js ──► @m3e/mcp/dist/cli.js（stdio）
       │                  │
       │                  ├─ tools/list ──► mcp__m3e__* 注册（只对当前会话可见）
       │                  └─ Studio 探活/启动 ──► host/studio-serve.mjs ──► studio/
       │
       └─ client.js（输入框 chip）── POST /m3e/api/surface {sessionId, surface}
```

每个会话的开关存在 `<DSH_HOME>/plugins-data/m3e/sessions.json`。所有工具（两个自有工具与 MCP 编目工具）都注册进插件自己的 `AgentToolRegistry`，并通过 `ctx.tools.include` 挂入一次；每个 live Agent 以及每次切档时调用 `set(agent, names)`，所以每个 Agent 只看得到自己会话的工具。整个进程只有一个 MCP 子进程，由所有开启的会话共享；最后一个会话关闭或释放后停止。

![两行六屏手机音乐播放器：上面 A 由模型自己决定设计，下面 B 按 brief 实现；每行依次是资料库、正在播放、队列](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/demo-compare.jpg?v=2)

一张简单的对比：上图是同一提示词、不给 brief 时模型自由发挥的结果；下图用从 Studio 导出的 brief。差别不只在配色——brief 把形状、字体、层级和组件选择都固定下来，模型不再自行决定这些。

## 限制与非目标

- 这是编目桥，不是代码生成器。它只暴露 `@m3e/mcp` 的查询工具，不生成页面、组件或应用代码。
- 它不代理、不修改、也不渲染 Studio 内容。Studio 是独立的静态站，跑在 4317 端口。
- 它不做后台网络检查。只有 `/m3e update` 和 chip 的「检查更新」会联网。
- 包内 Studio 是只读的，没有 `/bake` endpoint；重新固化剪影在 `m3e-studio` 开发目录里做。

## 开发

架构说明、本地环境和发布检查见 [`AGENTS.md`](https://github.com/L1daye/dsh-m3e-mcp/blob/main/AGENTS.md)。快速检查：

```powershell
npm test          # CLI 解析 + 会话状态单测
npm run probe     # 完整桥探针，不用重启 DSH
npm run check-version
```

## 支持

在 [github.com/L1daye/dsh-m3e-mcp/issues](https://github.com/L1daye/dsh-m3e-mcp/issues) 提 issue，附上 `/m3e status` 输出和复现步骤。

## License

MIT，见 [LICENSE](LICENSE)。
