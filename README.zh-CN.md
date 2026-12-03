# dsh-m3e-mcp — 官方 @m3e/mcp 的 DSH 桥

[English](README.md) · 简体中文

[![npm](https://img.shields.io/npm/v/dsh-m3e-mcp.svg)](https://www.npmjs.com/package/dsh-m3e-mcp) [![GitHub](https://img.shields.io/badge/source-GitHub-181717?logo=github)](https://github.com/L1daye/dsh-m3e-mcp)

把官方编目服务器 [`@m3e/mcp`](https://github.com/matraic/m3e/tree/main/packages/mcp) 的六个工具桥进 DeepSeek Harness，并给一个两档开关：

| 档位 | 行为 |
|---|---|
| **开启** | 用 Host 自己的 `process.execPath` spawn `<@m3e/mcp>/dist/cli.js`（不走 PATH、不走 npx），把它的工具注册成 `mcp__m3e__*` |
| **关闭** | 全部从注册表摘掉，子进程停掉 —— 0 工具、0 进程、0 上下文 |

六个工具：`list_components` / `get_component` / `search_components` / `get_usage_example` / `get_react_wrapper` / `list_css_properties`。
两个自己的：`m3e_status`（只读体检）、`m3e_surface`（开关，也可直接用工具切）。

![M3E Studio 的六个页面：形状、配色、动效、组件、字体、对比度，右栏始终是导出的 brief JSON](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/studio-views.jpg)

包里那份 Studio 的八页里挑的六页。左栏选，右栏实时就是这段 brief JSON；预览全是真 `@m3e/web` 组件，色值由 `m3e-theme` 现场算，不是示意图。

## 装

`@m3e/mcp` 是这个插件自己的 dependency，**装插件就把它一起装下来，不用再 `npm i -g`**。包里还带了一份裁剪过的 M3E Studio，装完就有，不用另外 clone。

```powershell
npm i dsh-m3e-mcp
```

开发态要改代码就直接链本目录：

```powershell
# profile 里加两行：
#   dependencies:  "dsh-m3e-mcp": "link:<本目录>"
#   dsh.profile.bundles: ["dsh-m3e-mcp"]
# 重启 DSH
```

用 `link:` 挂开发目录时，profile 那侧的包管理器不会替你装被链对象的依赖 —— 先在插件目录跑一次 `npm install`。
从 tarball / registry 安装的话 npm 会自己装好，这一步可以跳过。

> **国内网络**：`npm install` 这一步要从 npm 源拉 109 个包（约 59 MB），慢或不通时先把源换成国内镜像：
> `npm config set registry https://registry.npmmirror.com`（或单次 `npm i --registry=https://registry.npmmirror.com`）。
> 安装期需要网络；运行期只有你主动敲 `/m3e update` 或点「检查更新」才联网（先查 npmmirror，失败再查 npmjs）。其余路径全程离线——插件只 spawn 本地 CLI，不访问 GitHub，也不访问任何 CDN。

CLI 按四条路找，顺序即优先级：

1. `config.cli` —— 显式写死，永远第一（写错了就报错，不会被别的路悄悄顶掉）
2. 插件自带的 `@m3e/mcp` —— `require.resolve` 从包目录往上走，覆盖 npm 嵌套落点与 pnpm 提升两种
3. npm 全局目录 `%APPDATA%\npm\node_modules` —— `npm i -g` 的老用户仍然算数
4. `npm_config_prefix` —— 换过 `--prefix` 的人

自带那份永远排在全局前面：跑哪一版由插件的 `package-lock.json` 决定，不被用户碰巧全局装了什么牵着走。
全局那份不会消失，只是降级成兜底；两份同时存在时 `m3e_status` 会多一行 `also on disk（未使用）`，
如果闲置那份反而更新，会在后面标一个 `（比在用的新）`。这两串是写死的输出，不随界面语言翻译。

两道硬门槛：Host 的 Node 必须 >= 22，解析到的 `@m3e/mcp` 必须 >= 2.13.8。不满足时 `startClient` 直接拒绝并说明原因，
`m3e_status` 里 `nodeSupported` / `cliOutdated` 会亮出来——不会让你对着一个起不来的进程猜。
四者都不中时它会明说查过哪几处。

代价：插件目录会多出约 67 MB——59 MB 依赖（`@m3e/mcp` 拖着 `@m3e/web`、`@modelcontextprotocol/sdk`、`lit` 等 109 个包）加 8.4 MB 的 Studio。

## 三个入口

同一件事可以在三个地方做，行为一致：

| 入口 | 适合 |
|---|---|
| 输入框左侧那颗 chip | 鼠标党；菜单里还有「自检」「检查更新」 |
| `m3e_surface` 工具 | 让模型自己切；`m3e_status` 看体检结果 |
| `/m3e on\|off\|status\|selfcheck\|update\|studio` | 键盘党、headless、没有 web 界面的 profile |

![输入框左侧的 m3e chip 展开后的菜单：关闭 / 开启 / 自检 / 检查更新 / 打开 Studio](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/chip-menu.png)

菜单里除了两档开关，还有「自检」「检查更新」「打开 Studio」。chip 上的 `6/6` 是当前可见的工具数。

`/m3e selfcheck` 会真的调一次 `list_components` 并报出阶段与耗时——比"工具好像没反应"有用。
`/m3e update` 是**唯一**会联网的动作：显式触发，查 npmmirror、失败再查 npmjs，6 秒超时，只报告不安装。
`/m3e studio` 与 chip 菜单里的「打开 Studio」是同一条路：先探活 `127.0.0.1:4317`，可达就开新标签页。

Studio **随包发**：插件里带了一份从 m3e-studio 裁出来的静态站（`studio/`，377 个文件 / 8.4 MB），装完插件就有，不用另外 clone 一个仓库。它会**跟着插件一起启动**（`studioAutostart`，默认开）：插件加载时先探活，没起就 spawn，DSH 关掉时收掉——所以重启电脑之后不用再手动 `npm run studio`。探活可达时不会起第二个（沿用已在跑的那个）。

细节：
- 目录优先级：`studioDir` 配置 → 包内 `studio/` → 插件旁边的 `m3e-studio`（开发态）。包内那份由 `host/studio-serve.mjs` 提供，另外两种走各自的 `dev/serve.mjs`
- 想换回自己的 Studio 源码：在 `cordis.patch.yml` 里写 `studioDir: <目录>`，该目录必须含 `dev/serve.mjs`
- 想让桥"只管跳转、不要替我起进程"：`studioAutostart: false`
- 端口被别的程序占着：探活会看到它，桥不会去抢
- 起不来时 chip 会红字说明原因（目录没找到 / 没有入口脚本 / 超时），`/m3e studio` 也给同一句话
- 包内那份**没有「固化剪影」按钮**：它要写盘，而包目录可能只读。重新固化是开发态的事，结果随包发
- 桥不代理 Studio、也不读它的源码

子进程意外死掉时，插件的 `autoReconnect`（默认开）会按 1s / 4s / 9s 重连，60 秒内最多 3 次；第 4 次停手并把原因写进状态。手动关掉会清空这个计数，不会把进程又拉起来。

## 给了 brief 和没给 brief

同一个提示词、同样只跑一轮，A 什么都不给，B 先在这份 Studio 里挑好设计语言、把 brief 一起喂进去。两边各拍三屏——资料库、正在播放、队列：

![两行六屏手机音乐播放器：上面 A 由模型自己决定设计，下面 B 按 brief 实现；每行依次是资料库、正在播放、队列](https://raw.githubusercontent.com/L1daye/dsh-m3e-mcp/main/docs/demo-compare.jpg?v=2)

差别不只在配色。B 的正在播放多了音质标签、引言和底部操作条，封面是挑过的五边形剪影；队列面板带 `1/8` 进度环和三个排序按钮。A 的对应页面只有封面、进度条和一排控件，队列是一张列表。三屏之间 B 的形状、字体、层级出自同一套取值；A 的封面则各走各的渐变。

## 开关状态

存在 `<DSH_HOME>/plugins-data/m3e/bridge.json`，重启后保持上次选择。

## 开发

```powershell
npm install              # 首次 / 拉新代码之后：@m3e/mcp 是 dependency
node tests/probe.mjs     # 不重启就验：起假 ctx、真跑一个 tools/call、再关再开
```

一共 36 条，分九组：版本比较 3、启动面 4、版本门槛 2、开关 4、`/m3e` 命令 5、错误注入 7、自动重连 2、Studio 自启 4、win32 存活判据 5。全绿 36 条且退出码 0 才算过；非 Windows 上最后两组打印 `[skip]`，少 7 条属于正常，不是回归。

其中两组值得单独知道：一条断言 CLI 走的是插件自带那份（`source=package`），回落到全局就判失败，因为那意味着"装插件就自带了"这条没成立；另一组用 `tests/fixtures/fake-mcp.mjs` 注入四种故障——握手超时、`tools/list` 超时、`tools/call` 超时、启动即崩——确认失败被如实报出、工具面回滚、进程不漏。

细节和踩过的坑见 [AGENTS.md](AGENTS.md)。

## License

MIT，如 `package.json` 所声明。仓库里没有 LICENSE 文件。
