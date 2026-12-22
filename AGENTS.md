# AGENTS.md — 接手 dsh-m3e-mcp 的人（或模型）先读这个

## 这是什么

**一句话**：把官方 `@m3e/mcp` 服务器桥进 DeepSeek Harness，并给一个**按会话隔离**的两档开关。

**为什么需要它**：DSH 不读工作区的 `.mcp.json`，也不随包提供通用的 MCP 客户端。
现在每个 `mcp__*` 工具都是某个插件自己 spawn 子进程换来的（`dsh-aoci`、`dsh-unslop` 都是这个模式）。
所以这个包做三件事，一件都不能少：

1. 用 `process.execPath` 起 `@m3e/mcp` 的 stdio 进程（不依赖 PATH、不依赖 npx）
2. 把它 `tools/list` 出来的工具注册成 `mcp__m3e__<tool>`
3. 给一个按会话的开关：本会话关掉时工具全部不可见；没有任何会话开启时**连进程都不留**

第 3 条是它和"照抄一份 unslop"的区别：六个编目工具在不用的时候是纯噪声，`0 工具 + 0 进程` 才是真的省；按会话隔离避免一个会话开启污染所有会话。

## 结构

```
host/index.js       桥本体：surface 读写、工具注册/摘除、Studio 自启、/m3e/api/* 五条路由（CLI 解析见 cli-resolve.js）
host/cli-resolve.js CLI 四路解析的纯逻辑：parseVersion/compareVersions/isNewerVersion + cliCandidates/resolveCli（依赖注入，可单测）
host/mcp-client.js  通用 stdio MCP 客户端：CLIENT_INFO 版本运行时读 package.json（单一真源）
host/http-util.js   令牌鉴权 + 环回/Host 校验（同上复制，未改）
host/session-state.js  按 Session 的开关状态纯逻辑：normalize / read / write / enabledSessionIds（5 项单测）
host/studio-serve.mjs  包内 Studio 的只读静态服务器：同 argv 约定，但不实现 POST /bake
client.js           输入框左侧那颗开关（关闭 / 开启），走 /m3e/api/surface
icon.svg            插件图标：24×24 透明底，造型取自 <m3e-switch>（胶囊 track + 选中态 handle + 目录圆点），紫 #7c5cff 与 chip 同色
icon-preview.html   图标的预览页（16/20/24/32/48/64，明暗两套，外加和 chip 的并排对照）；开发用，不打进包
cordis.patch.yml    bundle patch，一行挂进 Harness；注释里列了常用 knob 与 reconnectDelaysMs（只给测试用）
dsh.plugin.json     插件清单：contributes.tools 两个 + contributes.mcp ["m3e"]
tests/probe.mjs     不重启就能验的冒烟脚本（见下，42 项，按 0.3.0 的 AgentToolRegistry 契约）
tests/cli-resolve.test.mjs  host/cli-resolve.js 的单测：node --test（11 项，不起进程）
tests/session-state.test.mjs 会话开关状态的纯函数测试（5 项）
scripts/check-version.mjs   发布前校验 package.json / dsh.plugin.json / CLIENT_INFO 版本一致（--fix 同步）
tests/fixtures/fake-mcp.mjs  按模式装死的假 MCP server，只给错误注入用（hang-init / hang-list / hang-call / crash）
tests/fixtures/studio/dev/serve.mjs  只回 200 的假 Studio，验"插件拉起/收起它"这个动作，不复制真站的渲染
tests/reconnect.mjs 自动重连的独立验证进程（子进程归属清晰，探针读它的 JSON 结论）
scripts/vendor-studio.mjs  发版前把 ../m3e-studio 拷成包内 studio/，清单只取它自己的 import map
studio/             生成产物：379 个文件 / 8.5 MB 的静态站。不进 git，但**必须在 package.json 的 files 里**
.gitignore          挡 node_modules / dist / studio / *.log；studio/ 虽被忽略，仍随 npm 包发出去
```

状态文件：`<DSH_HOME>/plugins-data/m3e/sessions.json`（`{ sessions: { "<SessionId>": { surface: "on" | "off", updatedAt } } }`），令牌在 `http.token`。每个会话独立，新会话默认 off。

`npm install` 之后会多出 `node_modules/`（109 个包、约 62 MB）和 `package-lock.json`：
`@m3e/mcp` 现在是本插件的普通 dependency，随插件走，不再要求用户先 `npm i -g`。

## 三条硬事实（踩过才知道）

1. **DSH 不吃 `.mcp.json`。** 往工作区根写 `{"mcpServers":{...}}` 不会生效——那是 VS Code / Codex 的约定。DSH 的 MCP 只能由插件自己持有客户端。判断依据：`settings.yaml` 和 profile 里都没有 MCP 配置位。0.3.0 的 asar 里新增了 `@deepseek-ai/dsh-mcp-*` 系列包，但本插件仍自持 stdio 客户端，不依赖这些内部包。
2. **DSH 0.3.0 起，按会话可见性只能走 `AgentToolRegistry`。** `ctx.tools.register(tool, { when })` 的 `{ when }` 已被删除，第二个参数会被静默丢弃——插件不报错、照常加载，但所有会话都能看到并调用工具。现在所有工具（2 个自有 + N 个 MCP）只 `register` 进插件自己的 `agentTools`，`ctx.tools.include(agentTools)` 只调一次；绝不能再直接 `ctx.tools.register(...)` 到根注册表，否则同样泄漏给所有会话。`set(agent, names)` 按 Agent 对象身份（WeakMap）记账，且对未注册名字抛错：必须先完成 registry 内的注册/注销，再对所有 live Agent 重新 `sync`；同步时要用真实的 Agent 对象（`agent/created`、`ctx.agents.list()`、`exec.agent`），不要拿 `{ id }` 假对象冒充。`@deepseek-ai/dsh-tools/pipeline` 能 import 就用宿主的 `AgentToolRegistry`，import 不到时用 `localAgentToolRegistry()`（与 `dsh-aoci` 同款契约等价兜底）。
3. **`--dsw-alias-brand-primary` 不是紫的。** 它是 `neutral-bluish-50/1000`，深色主题下接近白；`--dsw-alias-state-warn-primary` 是琥珀 `rgb(245,158,11)`。所以开关的"开启"态用了自己的变量 `--dsh-m3e-on`，默认 `#7c5cff`（从用户给的截图里采样出来的紫色，不是随手挑的）。想换色就覆盖这一个变量。

## 开关的工作方式

```
client.js  →  POST /m3e/api/surface {surface:"off"|"on", sessionId}
           →  host: writeSurface(sessionId) 写 sessions.json
                    applySurface(): 仅当至少一个 live Session 仍为 on 时保留 client；
                                    否则 disposeMcpTools() + stopClient()
                    所有工具注册进插件自己的 agentTools（AgentToolRegistry），ctx.tools.include(agentTools) 一次；
                    set(agent, names)：本会话 on 时给「此刻 registry 里已注册的名字」，off 时给 []；
                    agent/created / agent/disposed / 每次切档 / MCP 重连后都重新 sync
```

- 新会话默认 off；只有该会话的历史状态为 on 时才自动拉起。一个会话开启不影响其他会话。
- 切换是**立即**的，不用重启 DSH；只有 `client.js`（前端那一半）改动才需要刷新窗口。
- 工具自身的 `execute` 会检查 `runtime.client`，关掉后调用会报一句明确的话，而不是挂死。
- 子进程意外死后 `autoReconnect`（默认 true）按 1s/4s/9s 退避重连，60 秒窗口内最多 3 次；第 4 次停手并把原因写进 `lastError`。手动 `off` 会清空这个计数。
- 三个入口都能切：chip 菜单、`m3e_surface` 工具、`/m3e on|off|status|selfcheck|update|studio` 命令。
- Studio **现在随包发**：`studio/` 是 `npm run vendor` 从 m3e-studio 生成的一份静态站（按它的 import map 裁剪，379 个文件 / 8.5 MB），装完插件就有，不用再配 `studioDir`。桥不代理它、不依赖它的源码，但**会把它拉起来**：插件加载时先探活 `studioUrl`（默认 `http://127.0.0.1:4317/`），没起就 spawn，卸载时收掉。目录三源，顺序是 `studioDir` 配置 → 包内 `studio/` → 插件旁边的 `m3e-studio`（开发态），**每个来源自带入口脚本**（包内走 `host/studio-serve.mjs`，其余走 `dev/serve.mjs`）。包内那份不实现 `/bake`。`studioAutostart: false` 退回"只探活、只跳转"。`/m3e/api/studio?start=1` 是"点了才起"的那条路，chip 的"打开 Studio"在不可达时会走它。
- `selfcheck` 会真的调一次 `list_components`（不是只列工具），结论带阶段与耗时；它**不会**替用户把开关打开——surface 关着就直接报 `surface is off`。

## 怎么开发

```powershell
cd E:\test\dsh-m3e-mcp

# 0) 依赖（首次、或 package.json 变了之后）
npm install
#    @m3e/mcp 是 dependency。link: 安装法下 pnpm 只建软链、不装被链对象的依赖，
#    所以开发态这一步必须自己跑，否则 CLI 会回落到全局那份、probe 的路线判据直接红。

# 1) 不重启就验（假 ctx 跑 apply，真起进程、真调一次、再关再开）
node tests/probe.mjs
#   全绿是 42 项，退出码 0。分组固定，改断言时按这十组对数（3+1+2+7+4+5+7+7+2+4）：
#     3  版本比较：相等 / 大小与预发布序 / 解析不了按相等
#     1  版本单一真源：package.json = dsh.plugin.json，client 从包清单读
#     2  0.3.0 门禁：off 会话看不到本插件工具 / 工具只注册进 AgentToolRegistry 不注册到根 ctx.tools
#     7  启动面：注册 8 个工具且只有开启会话可见 / list_components 有输出 / m3e_status 返回值是 lossless JSON / running 6/6 / CLI 的 source=package / CLI >= 2.13.8 / node >= 22
#     4  开关：m3e_surface 返回值是 lossless JSON / 关掉 0 工具且进程停 / 再开 6 个 / 渲染带 6/6 计数
#     5  /m3e 命令：status / selfcheck / off+on / studio 给地址 / 非法参数给用法
#     7  win32 存活判据：kill 后不自欺 / MCP 工具消失且自有工具保留 / 另一会话仍不可见 / 再点开启真重启 / 并发只起一个 / 不留孤儿 / 收尾停在 on
#     7  错误注入（tests/fixtures/fake-mcp.mjs）：握手超时 2、tools-list 超时 2、tools-call 超时 2、启动即崩 1
#     2  自动重连：被杀后自己回来 / 连崩 4 次停手（跑在独立进程 tests/reconnect.mjs）
#     4  Studio 自启：拉起 / 卸载收起 / studioAutostart=false 不起 / studioDir 指错说清原因
#   不是 win32 时，"自动重连"与"win32 存活判据"两组打印 [skip]，少 9 项（33 项通过）——别当成回归。

# 2) 语法
node --check host/index.js ; node --check client.js

# 3) 重装（开发态用 link，不需要 npm i）
#    profile: dependencies["dsh-m3e-mcp"] = "link:E:/test/dsh-m3e-mcp"
#             dsh.profile.bundles 里加 "dsh-m3e-mcp"
#    node_modules 下建 junction 指向本目录
```

打包给别处用：

```powershell
npm pack --pack-destination dist        # 注意 files 白名单，别把 tests/ 漏了
```

## 已知坑

- **CLI 找不到 ≠ 插件坏了。** 四条路，顺序即优先级：`config.cli` → 插件自带的 `@m3e/mcp`（`require.resolve('@m3e/mcp/package.json')` 定包目录，再读该包自己的 `bin` 找 `dist/cli.js`；`require.resolve` 失手时手动逐级往上走兜底）→ npm 全局目录（`%APPDATA%\npm`）→ `npm_config_prefix`。前两条命中时 `m3e_status` 报 `source: package`。四者都不中时它会明说，`startClient` 抛错但不会让插件崩。配了 `config.cli` 但文件不存在 → 直接报"这个路径不存在"，不会悄悄回落到下一路。
- **`link:` 不装依赖，全局那份也不会自动消失。** profile 用 pnpm + `nodeLinker: hoisted`，插件写成 `link:E:/test/dsh-m3e-mcp`：pnpm 只建软链，不装被链对象的依赖；而且 profile 里提升出来的 `@m3e/mcp` 落在 `~/.dsh/profiles/*/node_modules`，不在插件的真路径上（Node 从 realpath 开始解析）。所以开发态必须自己 `npm install`。两份同时存在时跑的是插件自带那份——版本由本包的 `package-lock.json` 决定，全局那份只当兜底，`m3e_status` 会多一行 `also on disk（未使用）` 点名它。
- **两道门槛，不满足就不启动。** `MIN_CLI_VERSION = 2.13.8`（这个桥对着那版协议写的）和 `MIN_NODE_MAJOR = 22`（`@m3e/mcp` 的 engines，而子进程用的是 Host 自己的 `process.execPath`）。`startClient` 先判这两条再 spawn，`m3e_status` 会打出 `cliOutdated` / `nodeSupported` 和"比在用的新"的那份闲置副本。版本比较在 `compareVersions()`，解析不了的一律当相等——宁可漏一个告警，也不制造假告警。
- **`runtime.client` 非空 ≠ 进程活着。** 子进程退出后 client 对象还在，所以判活一律走 `clientAlive()`（`client.state.running`），不能用 `Boolean(runtime.client)`。`onDown` 会 `stopClient()` 把工具面归零。改回旧写法会重演"status 报 running、再点开启也不重启"——`tests/probe.mjs` 有两条用例守着。
- **`applySurface` 是串行的。** 并发两次 on 会各 spawn 一个子进程，先起的那个没人 stop，变成孤儿（宿主活着期间一直在跑）。`switching` 那个 Promise 保证后到的调用复用同一次切换。
- **自动重连只补"意外死"，不补"用户想要它停"。** 触发条件三条：`autoReconnect` 开、至少一个 live Session 仍是 on、60 秒窗口内崩溃次数 ≤ 3。关掉最后一个开启会话会清空计数并停掉进程，不会把进程又拉起来。重连走的是同一个 `applySurface`，所以和手动切档不会各起一个。
- **Studio 永远是"先探活、再 spawn"。** 顺序反了就会在端口上叠出第二个进程（重启电脑后残留的那个还没死，新起的抢不到端口、退出，然后用户看到"起不来"）。同理：只有 `probeStudio()` 明确不可达才 spawn，`startStudio()` 并发调用共享同一个 Promise。卸载时必须 `stopStudio()`，否则 DSH 关了它还占着 4317。
- **vendor 的清单只有 import map 一份。** `scripts/vendor-studio.mjs` 直接读 studio 自己的 import map 逐条拷——页面里少一条映射就是整页白屏，所以不要另外维护第二份文件清单。`@m3e/web/dist` 超过 2 MB 不整份搬（9.9 MB 的 .js 里只有 85 个模块被映射），因此**显式条目必须完整**：加一条 import 就得确认它在那张表里，否则打包版会在那个组件上白屏。
- **`/m3e` 不依赖 DSH 的内部包。** `CommandDefinitionId` 在运行时就是恒等函数（`brand.js` 里 `return id`），所以传字符串 `'dsh-m3e-mcp'` 即可；用 `ctx.inject(['commands'], …)` 注入而不是写进 `inject` 数组，这样没有该服务的 profile 也能加载插件。
- **`update` 是整个插件唯一会主动联网的动作。** 只在用户显式敲 `/m3e update` 或点 chip 里的"检查更新"时才请求 registry（先 npmmirror、失败再 npmjs，6s 超时），不做后台轮询、不改装任何东西；其余全部路径运行期零外网。
- **Windows 上建软链用 junction。** `New-Item -ItemType SymbolicLink` 需要开发者模式/管理员；`Junction` 不需要，且 `npm pack` / Node 解析都认。
- **`/m3e/api/*` 五条路由都要过 `guarded()`。** token 路由本身是 `{ token: false }`（否则先有鸡还是先有蛋），其余四条（surface / selfcheck / update / studio）必须带 Bearer；client 侧对 401 会重新 bootstrap 一次。
- **不要在 host 里硬编码那六个工具名。** 它们是 `tools/list` 的返回值；上游加一个工具，这里应该自动多一个。硬编码清单会让"官方更新了我们却没跟上"变成静默错误。
- **客户端渲染失败是静默的。** `Chip()` 包了 try/catch，异常会渲染成一行红字而不是消失——改了 `client.js` 之后如果那颗开关不见了，先看有没有红字。

## 路线图

1. ~~**把 `@m3e/mcp` 变成插件的普通 dependency**~~ —— **0.2.0 做了**：`dependencies: { "@m3e/mcp": "^2.13.8" }`；四条路按"自带优先"重排，全局那份降级为兜底；`m3e_status` 报 `cliSource` / `cliVersion` / 没被用上的那份；`tests/probe.mjs` 加了一条路线判据（不中就是 `source=global`，直接判失败）。
2. ~~**版本共存**~~ —— **0.2.1 做了**：`MIN_CLI_VERSION = 2.13.8` + `MIN_NODE_MAJOR = 22` 两道门槛，`compareVersions()` 自己写（不引依赖），`m3e_status` 报 `cliOutdated` / `nodeSupported`，并把"比在用的新"的闲置副本标出来。
3. ~~**错误注入测试**~~ —— **0.2.2 做了**：`tests/fixtures/fake-mcp.mjs` 按 `FAKE_MCP_MODE` 装死（hang-init / hang-list / hang-call / crash），probe 用独立假 ctx 起四个实例断言：超时后不进 running、`lastError` 指到具体阶段、`tools/list` 失败会回滚工具面、握手失败会收掉子进程、`tools/call` 超时不误杀 server、崩溃带退出码。为此 `initTimeoutMs` / `listTimeoutMs` 从常量变成可注入（默认 20s / 30s）。
4. ~~**工具校验收紧**~~ —— **0.2.1 做了**：`client.js` 的 POST 不再 `.catch(() => {})`；失败时 chip 变红、显示"失败"+原因、8 秒后退场，并重拉一次真实状态把档位弹回。

5. ~~**Studio 随包发**~~ —— **做了**：`scripts/vendor-studio.mjs` 按 import map 裁出 379 个文件 / 8.5 MB 的静态站；`host/studio-serve.mjs` 只读服务且不实现 `/bake`；目录解析变成 `studioDir` → 包内 → 兄弟目录，每个来源自带入口脚本。装完插件就有 Studio，不用再配路径。
6. ~~**@m3e/mcp 2.15.1**~~ —— **0.5.6 做了**：依赖 ^2.15.1（@m3e/web 2.15.1）；修了 m3e_surface 返回值带 `error: undefined` 导致的 "value is not lossless JSON"（成功路径不再带 error 字段）。

## 不要做

- **不要在这层再包一层语义**（比如"帮我挑组件"）。官方工具就是编目，桥就该只做搬运。
- **不要把开关做成三档以上**。用户明确要的是"要 / 不要"，多一档就多一份解释成本。
- **不要在没有 `tests/probe.mjs` 通过的情况下说"改好了"**。它 20 秒跑完，能同时验证注册、调用、卸载三件事（42 项，含版本单一真源、0.3.0 AgentToolRegistry 门禁与 lossless JSON 返回值断言）。
- **纯逻辑改动先跑 `npm test`**（`tests/cli-resolve.test.mjs` 与 `tests/session-state.test.mjs` 共 16 项，<100ms）：改 CLI 解析、版本比较或会话状态时单点定位，不用等 20 秒 probe；两层都要绿。
- **改版本号只改 `package.json`**，然后 `npm run check-version`：`dsh.plugin.json` 与 `CLIENT_INFO` 都从它派生，三处不一致会让 serverInfo 上报假版本。
- **不要假设 `.mcp.json` 会生效**（见上面硬事实 1），这条已经浪费过一次时间。

<!-- aoci:begin -->
## AOCI Repository Cognition

AOCI maintains a stable, versioned, incrementally updatable repository-level cognition layer so models can reuse their understanding of this system across tasks.

`aoci.txt` is a structured cognition index for models. It assigns one independent Entry to every managed file, database table, or other managed object. Symbolic tags and F/R/A/S semantics describe the object's core responsibility, important relationships, external contracts, and non-obvious constraints or design decisions needed to understand or modify the system.

The Header, directory sections, and all Entries form the complete repository index. They can cover frontend, backend, configuration, database structures, and other managed content. When managed content changes, normally only the affected cognition Entries need maintenance; the complete index does not need to be regenerated.

AOCI provides a high-density view of system architecture, object responsibilities, important relationships, external contracts, and key constraints.

### How it works

AOCI uses a model-generated, model-read cognition loop.

Header, Entry, and Curation semantics follow only the current machine-issued Plan and live Guide. The Host model independently authors them from the current bound evidence.

Entry semantics must come from the model's understanding of actual evidence. Never derive, prefill, assemble, or rewrite index semantics solely from paths, filenames, extensions, an AST, symbol lists, dependency scans, regular expressions, fixed templates, or rule engines.

For a Fresh Bootstrap, follow only the current machine-issued Plan and live Guide. When they require authoring, the Host model authors Root, Meta, tags, and F/R/A/S, supplies its authoring-run declaration, and binds it to the Plan, Evidence, and complete Candidate. Never ask AOCI to set `origin=host_model`, manufacture a receipt, or turn a generated framework into semantics. Do not reconstruct the Onboarding progression here. Internal batches are not user decisions; stop only at an existing approval boundary or a real safety, drift, CAS, or Recovery condition.

### Minimal entry points

- `aoci_rules`: obtain the session-level runtime contract for the current AOCI version.
- `aoci_overview`: establish or restore complete cognition for this repository.
- `aoci_maintain`: after managed objects reach their final stable state, check whether cognition needs maintenance.
- `aoci_update_entry`: submit a complete semantic update batch bound to current evidence and source digests.
- `aoci_report`: when the current layout and tool state support it, record follow-up work if evidence is insufficient to generate semantics reliably; do not guess.

For other MCP tools, CLI commands, parameters, and specialized workflows, follow current tool descriptions, Guide, and `--help` output. This file does not duplicate the full manual.

This managed block defines only repository integration, cognition use, and task-closing principles. `aoci_rules` carries the current session contract. Live Guide output carries the execution order and stop conditions of the current Plan. Tool Schema, Spec, and Validator carry machine structures and criteria. Prompt, Description, README, and static documentation cannot override those machine facts.

### Establishing, generating, and restoring cognition

1. At the beginning of every new Agent Run, first determine:

   - whether this repository already has a usable complete AOCI index; and
   - whether current context already contains complete repository cognition that matches this repository root, current index version, and current AOCI service, and that the model can still use reliably.

2. When the repository has a usable complete index but the current Run lacks reliable complete cognition, call `aoci_rules` first and then `aoci_overview`.

   Reuse complete cognition directly while it remains reliable. Local uncertainty does not by itself require mechanically rereading the system-wide view. Once reliable cognition is established, use it as the repository-level system context by default and read only the source, tests, configuration, and contracts the current task directly needs, widening that evidence only when a specific missing fact could change the answer or the verification; AOCI never replaces direct source evidence for the objects being changed or the behavior being verified.

   A Run that resumes from a known Host context compaction, including a Host-injected compaction summary, must treat prior model cognition as unreliable. The compacted handoff must not retain or summarize the formal Whole-Index or any Overview Header, Entry, Chunk, Challenge, or Attestation body; it may retain only receipt identity, unfinished write or Recovery state needed for safe continuation, and an instruction to reload immediately. Whole-Index semantics or a receipt copied into that handoff cannot prove that the resumed model's current cognition is reliable. If the runtime contract is no longer reliably present, call `aoci_rules` first. Before continuing the business task, make an ordinary complete Whole-Index `aoci_overview` request (`check_only` absent or false) with `refresh_reasons=["context_compaction"]` and a fresh `refresh_event_id`; do not use `check_only` or a cognition probe. Follow every exact `next_cursor` through `completed=true`, confirm delivery, and submit one Attestation based only on the newly delivered body. After that fresh complete transport, a partial or failed Attestation consumes the generation and permits the existing source-bound continuation without another automatic Overview. If that request answers `delivery_mode=capacity_stop`, the Whole-Index does not fit this Host's context: do not retry or lower `chunk_tokens`; the stop consumes the generation, and the task continues source-bound without an unqualified complete-system claim.

   AOCI can report checkpoint and cognition-status facts for `context_compaction`, the machine `semantic_threshold` under the project `cognition_refresh_threshold`, or a major `phase_transition`. Use `check_only=true` when only those compact facts are needed. They advise the Agent but do not decide whether the model needs the system-wide view.

   When the Agent explicitly calls ordinary `aoci_overview` (`check_only` absent or false), AOCI must deliver the complete requested scope whenever a coherent CognitionSet can be formed. It must not suppress that body because a receipt already exists, a threshold was not reached, or no refresh reason is pending; the one exception is that capacity stop of a pending compaction refresh. Dirty or stale formal cognition is still delivered but is marked unreliable. Pending recovery or an incoherent snapshot fails closed without a mixed body.

   When an ordinary Overview reports `continuation_required=true`, submit its exact `next_cursor` automatically until `completed=true`. Do not ask the user to continue, begin the business task, or state a partial system conclusion. Request each Chunk in its own tool call; never fetch several in one script or merge their output. Stop the cognition chain on a missing, duplicate, or reordered Chunk, cursor failure, Index change, or `chunk_tokens` change. Until Attestation completes, never use Memory, source, Spec, `aoci.txt`, historical sessions, scope, search, or Entry reads to repair or supplement Whole-Index cognition. A challenge ordinal is the 1-based position in the formal Entry sequence; Header content, comments, blank lines, Section/Overview/Chunk markers, receipts, and Metadata are excluded, and Chunk Receipt ordinals use that same sequence. The Attestation must echo the Challenge's exact current `index_sha256`, `entry_sequence_sha256`, and `entry_count`; a prior Index, Entry sequence, count, or Attestation is invalid. After the complete chain, submit the existing model cognition Attestation once. One same-response JSON Schema or field-format error may be corrected once without changing semantic answers; a result short of pass (fewer than 80 percent of the ordinals fully correct, or more than one object identity miss) records an uncertain receipt, with no semantic retry or information bypass. During initial cognition it also blocks Root/Meta, Migration, layout-wide, or other unbound system decisions. During a context-compaction refresh with complete transport, unchanged cognition identity, aligned governance, and no Recovery or third-party conflict, the attempt consumes that refresh generation even when Attestation is partial or failed; continue the existing task without another automatic Overview. `system_mastery_percent` self-assesses only the system framework—architecture, responsibilities, strong relationships, stable external contracts, and high-entropy safety and maintenance constraints—not complete implementation or runtime knowledge. Keep machine Index coverage separate, and normally give the user only the prescribed single success or failure sentence derived from actual coverage, Challenge, Chunk, token, and mastery results. If the Host truncates a Chunk, request the same cursor once more and check its `chunk_sha256`; the server returns the identical bytes. Only if it is truncated again, stop and ask the user to set `overview_delivery.chunk_tokens` to a smaller valid value and restart; do not change it automatically.

   Interpret the additive cognition level independently from strict proof fields. `delivery_verified` means the Index was loaded and Host delivery was confirmed while complete cognition verification is still unfinished; describe that state as loaded and delivery-verified, never as no cognition or failure to understand the system. `cognition_verified` requires a passing Attestation (at least 80 percent of Challenge ordinals fully correct with at most one object identity miss), and `cognition_governed` additionally requires governance alignment. A generic complete-read failure sentence is reserved for an actual delivery fault.

   When an Overview response contains the optional `cognition-state/v2` projection, use its dimensions independently. Its Level ends at `model_cognition_usable`; `strict_attestation_verified`, `governance_aligned`, and `current_system_cognition_reliable` are independent states and never participate in that Level. An ordinal, object identity, Tag, or core F mismatch can make strict Attestation fail while model cognition remains usable; do not report that mismatch alone as proof that the model did not understand the system. Only `current_system_cognition_reliable=true` permits an unqualified current complete-system cognition claim. When the projection is absent, keep using the legacy interpretation above.

   An ordinary read-only audit, analysis, or check, a request not to modify code, or a request not to commit or push does not automatically mean strictly zero writes and does not alter the cognition-validity decision above. Codex Memory and historical Skills may only help recover experience, user preferences, and investigation directions. They cannot replace a current cognition receipt matching the repository root, index digest, AOCI service identity, and cognition scope. Project AGENTS and current AOCI identity take precedence over historical Memory for AOCI state.

   Treat a task as strictly zero-write only when the user explicitly prohibits Ledger, metadata, `.aoci` runtime assets, and every filesystem write. If necessary cognition establishment conflicts with that boundary, report the conflict and ask the user to decide or recommend an isolated copy. Never silently substitute Memory for current repository cognition.

3. If the repository has no usable complete index, or has only a minimal skeleton, an incomplete Header, unfinished Entries, or undecided required Curation, obtain `aoci_rules` and enter the current AOCI Guide when a formal complete AOCI index is required. Let Guide choose the next phase from actual repository state and complete the required safety steps.

   `aoci_maintain` does not replace the index-establishment workflow.

   Do not reconstruct or hard-code the full-index generation state machine in this file.

4. During a long-running task, the model is responsible for preserving the current cognition receipt and using the refresh gate correctly:

   - when the Host reports context compaction or the model knows the system-wide view was lost, follow the mandatory `context_compaction` reload rule above; AOCI cannot infer the Host event;
   - when entering a genuinely major phase, declare `phase_transition`, not a function, test run, or small step;
   - at a plausible stable checkpoint, use `check_only=true` to obtain the machine semantic count when that fact is useful;
   - except for the mandatory known-compaction reload, decide whether the current task needs another explicit scoped or complete Overview; and
   - keep the Dirty or Stale reliability state reported by AOCI until maintenance and alignment complete.

### Task closing and cognition maintenance

5. A purely read-only question, analysis, version check, or task that changes no AOCI-managed object does not require a maintenance-tool call. The AOCI version in use is `cognition_receipt.mcp_service_version` in any `aoci_overview` check_only or `aoci_maintain` response; the binary path is the `command` in the project's `.mcp.json`, and the CLI need not be on PATH.

6. When AOCI-managed objects change, call `aoci_maintain` once after they reach the task's final stable state. Do not maintain files individually after each intermediate edit.

7. If maintenance returns actual semantic candidates, the Host model must independently author the complete tag and F/R/A/S updates from each candidate's bound object and necessary evidence. Submit the complete candidate set for that current machine-issued batch in one `aoci_update_entry` call while preserving each path and the domain batch identity; `source_sha256` and `candidate_id` may be omitted, since the server takes them from the issued batch. `max_entries` limits one request and atomic transaction, not the logical plan, Whole-Index, or Managed Scope. When `remaining` is nonzero, call Maintain again after the successful Apply and continue from the new preimage; never shrink Index coverage or slice a returned batch to satisfy transport limits.

   When evidence is insufficient and the current layout supports `aoci_report`, use it instead of guessing, applying a template, or generating unsupported cognition merely to eliminate follow-up work.

8. Obey structured tool states and safety boundaries:

   - `repair_required`: repair only the explicitly identified candidates, then resubmit the complete current machine-issued batch;
   - `stopped`: end that write attempt and inspect `failed_step`, error, formal-write evidence, and Recovery. In auto mode, a proven zero-write closure is followed by a fresh Plan; a complete Intent with provable postimage is resumed; a policy-selected Rollback with exact preimage is completed and replanned. Stop the user task only when proof is unavailable, third-party bytes conflict, approval or external action is required, or another real safety boundary applies;
   - never ignore conflicts, approvals, human decisions, permissions, or safety signals; and
   - after alignment, do not repeat maintenance or writes; `refresh_ready_for_overview` is a checkpoint fact, and the Agent decides whether to request an ordinary complete Overview for its next phase.

   If any managed object changes after maintenance completes, the previous result is invalid. Complete closing again from the new final stable state.

9. When the user limits only business-file scope and does not explicitly forbid repository-managed assets, AOCI-managed assets may be updated during closing to preserve cognition consistency. Distinguish them from business files in audits and commits.

   When the user explicitly forbids changes to `aoci.txt`, `.aoci`, metadata, or any additional file, obey that restriction, do not write, and report any remaining inconsistency accurately.

### Specialized workflows

Initialization, complete-index generation, Header generation, Entries generation, database-structure indexing, Curation, human review, and failure recovery must follow only the instructions, commands, and safety stops returned by the current AOCI Guide or tool at the corresponding stage.

Do not preload, guess, or reconstruct these specialized workflows. The relevant Guide, tool descriptions, model Prompt, and CLI help provide platform invocation, request format, batch limits, approval rules, index-format details, and recovery steps as needed.
<!-- aoci:end -->
