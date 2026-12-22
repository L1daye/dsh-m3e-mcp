# dsh-m3e-mcp 适配 0.3.0-rc.2

## 结论

**需要适配。** 命中 1 个破坏点，且正好打在这个插件的核心卖点上：`ctx.tools.register(tool, { when })` 的
`{ when }` 在 0.3.0 被删除，第二参数被**静默忽略**——插件不报错、照常加载，但「按会话隐藏工具」
彻底失效。严重度 = **功能坏**（不是阻断：插件能加载，工具能注册能调用）。

其余三个重点表面（stdio 子进程生命周期、client slot 与注入声明、注入 service 是否声明齐全）核对**通过**，
不需要改。没有 `engines.dsh` 拒收问题。

## 现状

- **安装方式与版本**：`C:\Users\ldy16\.dsh\profiles\desktop\package.json` →
  `"dsh-m3e-mcp": "0.5.4"`（registry，非 link），同时在 `dsh.profile.bundles` 里。
  已安装副本 = `C:\Users\ldy16\.dsh\profiles\desktop\node_modules\dsh-m3e-mcp`。
  **本地源码 `E:\test\dsh-m3e-mcp\package.json` 也是 0.5.4，与 profile 实际使用版本一致，本文件无版本差异要写。**
- **engines / peer**（原样引用 `package.json:8-11`）：
  ```json
  "engines": { "dsh": ">=0.2.2-rc.1", "node": ">=22" }
  ```
  `dsh >= 0.2.2-rc.1` 覆盖 0.3.0-rc.2 → **没有被拒收**，这是它与 `dsh-union-search@0.40.0` /
  `dsh-plugin-bridge@0.5.2` 的区别。
- **0.2.2-rc.5 → 0.3.0-rc.2 下的加载结果**：加载成功。`m3e_status` / `m3e_surface` 两个工具都已注册
  （本会话实测调用过一次 `m3e_status`，正常返回；`m3e_surface` 只在工具表里确认存在，没有调用，避免切档改状态）。
  6 个 `mcp__m3e__*` 当前**不在**工具表里，原因是本会话
  surface=off、子进程没起（`m3e_status` 报 `not running — 0/0 tools`），**不是**注册失败。

## 命中的破坏点（逐条带证据）

### 1. `ctx.tools.register()` 的 `{ when }` 步进条件被移除 → 按会话隐藏工具失效

- **指南**：`v0.2.3-alpha.2/tool-registry-roots/guide.md`
  - Change 段：「`register(tool, { when })`、`resolve()`、`executable()`、`definitions()`、`schemas()`、
    `ResolvedToolSet`、`ToolActivationContext`、`ToolActivationError` … are **removed**」
  - Migration 第 3 条：「Replace `register(tool, { when })` with an `AgentToolRegistry` included in
    `ctx.tools`, calling `set(agent, names)` on `agent/created` … and for `ctx.agents.list()` at load」
- **本插件用法**：
  - `host/index.js:352` — `ctx.tools.register(mcpDefinition(tool), { when: ({ agent }) => … isSessionEnabled(sessionState, agent.id) })`
  - `host/index.js:608` + `host/index.js:612` — `const sessionGate = ({ agent }) => …` / `ctx.tools.register(definition, { when: sessionGate })`
- **宿主实证**：`app.asar` 里 `@deepseek-ai/dsh-tools/lib/index.js:477` 是 `register(tool)` —— **只收一个参数**，
  没有任何 options 形参；`register` 内部只走 `assertToolDefinition(tool)`，第二个实参被 JS 丢弃。
- **后果：功能坏**。三个可观察症状：
  1. **门禁完全不生效（已实测）**：本会话 id `9dee592f-b597-4d27-a796-b68341046114` 不在
     `C:\Users\ldy16\.dsh\plugins-data\m3e\sessions.json` 里，`host/session-state.js:23` 未命中即判 `off`；
     `m3e_status` 自己也报 `surface "off"`。但 `m3e_status` / `m3e_surface` **仍然在工具表里、仍然能调用** ——
     如果 `{ when }` 还在，这两个工具此刻应该对本会话不可见。
  2. **一旦任一 live 会话打开开关，工具就泄漏到所有会话**：`registerVisible()`（`host/index.js:347-360`）
     遍历 `runtime.tools` 无条件注册 6 个 `mcp__m3e__*`，注释里的「只有当前会话开启时才对该会话可见」已经
     不成立。开关变成只管进程、不管可见性。
  3. **界面会说谎**：`sessionCounts()` 仍按 `isSessionEnabled` 折算（`host/index.js:305`：
     `visible: isSessionEnabled(…) ? runtime.visible : 0`），所以 chip / `m3e_status` 会报 `0/6`，
     而模型实际拿到 6 个工具。

## 要做的事

1. **改用 `AgentToolRegistry`（指南 Migration 第 3 条给出的唯一替代路径）** — 验收见每条末尾。
   - `AgentToolRegistry` 从 **`@deepseek-ai/dsh-tools/pipeline`** 导入（不是包根；包根 `lib/index.js`
     的导出表里没有它）。已核对 `dsh-tools/lib/pipeline.js:2` 确实 re-export `AgentToolRegistry`。
   - 宿主自身的三个插件已经这么写，可直接照抄形状：`dsh-tool-agent-team/lib/index.js:151-168, 350-351`、
     `dsh-tool-document`、`dsh-plan-mode`。骨架（本项目对应位置在 `host/index.js:607-618`）：
     ```js
     const tools = new AgentToolRegistry()                         // 一次，插件生命周期内复用
     const sync = (agent) => tools.set(agent, enabled(agent) ? registeredNames : [])
     ctx.on('agent/created', ({ agent }) => sync(agent))
     ctx.on('agent/disposed', () => syncAll())
     ctx.tools.include(tools)                                      // 只 include 这一次
     syncAll()                                                     // 载入时对 ctx.agents.list() 补齐
     ```
     `host/index.js:620-653` 里已经有 `agent/created` / `agent/disposed` 和 `ctx.agents.list()` 的接线，
     基本是把 `runtime.liveSessions` 那套换成 `tools.set()`。
   - **验收**：`/m3e status` 在 off 会话里显示 `0` 个工具；此时工具表里查不到 `m3e_status`、
     `m3e_surface`、`mcp__m3e__*`；但 `/m3e on` 命令仍然能敲（它走 `commands` 服务，不走 `tools`）。

2. **注意 `set()` 的顺序约束（很容易踩）**：`set(agent, names)` 对未注册的名字**直接抛错**
   （`dsh-tools/lib/shared-DQyaYz78.js:1224-1229`：`cannot add unregistered tool "…" to an Agent`）。
   所以 `registeredNames` 必须取「此刻已经 `tools.register()` 进这个 registry 的名字」，而不是
   `runtime.tools` 里 MCP server 报的名字。当前 `registerVisible()`（`host/index.js:347-360`）是
   「先 `disposeMcpTools()` 再全部重注册」，改成 registry 后必须变成：**先在 registry 内换掉注册项，
   再对所有 live agent 重新 `sync()`**，否则断线重连 / 开关切换时会抛错并把工具面留成半截。
   - **验收**：连点两次「开启↔关闭」，再杀一次子进程等自动重连，全程无 `cannot add unregistered tool`
     报错，且 `m3e_status` 的 `total` 与实际注册数一致。

3. **修 `visible` 计数语义**：`runtime.visible` 现在是「这次注册了几个」的意思，不是「这个会话看见几个」。
   改成 registry 之后，`sessionCounts()` 应直接由 `enabled(sessionId) ? registeredNames.length : 0` 得出，
   不要再让 `context` 与 `when` 两套账各算各的。
   - **验收**：off 会话报 `0/N`，on 会话报 `N/N`，两个会话同时看同一个 `m3e_status` 时数字不同。

4. **把 `tests/probe.mjs` 的假 ctx 升级到 0.3.0 的 tools 契约**，否则它会继续**假绿**：现在的假 ctx
   只模拟「`register()` 返回 disposer」，`{ when }` 传进去也没人管，所以 37 项全绿也验证不出这个 bug。
   至少要让假 ctx 做到：`register()` 只收 1 参、`include()` 收一个 registry、`set(agent,names)` 校验名字已注册。
   - **验收**：新加一条用例「off 会话的工具表里没有本插件的任何工具」，在**旧代码**上必须是红的。

## 不要做的事

- 不要改 `D:\DeepSeek Harness` 下的打包代码（`app.asar` 是密封的），也不要建议用版号豁免。
- **不要用 `try/catch` 或在 `register` 外面包一层来"兼容" `{ when }`**：`register` 根本不抛错，
  它是**静默忽略**，catch 抓不到任何东西，只会让 bug 藏得更深。
- 不要改用 `ctx.tools.get()` / `restrict()` 之类去近似门禁——指南明确说这些是根注册表的查询面，
  不是步进条件；`restrict({deny})` 也不是按会话开关的东西。
- 不要动 `client.js` 的 slot 注册（见下面「核对通过」，那块是对的），也不要动 `host/mcp-client.js`
  （纯 Node stdio，零 DSH API 依赖）。
- **不要因为 `client.js` 里出现 `document` 就以为要用 `document_render` 之类的 Office 改名**：
  `client.js:198` 是 DOM 的 `document.getElementById('dsh-m3e-styles')`，与
  `v0.2.3-alpha.2/office-tools-renamed-document/guide.md` 的 `dsh-tool-office`→`dsh-tool-document` 改名
  无关（本插件既没声明 `office_*` 也没声明 `document_*` 工具）。
- 不要去改 `package.json` 的 `engines.dsh`（不是拒收问题，改了也没用）。

## 核对通过（不算命中，下一个 agent 别重复查）

| 表面 | 结论 | 证据 |
| --- | --- | --- |
| stdio 子进程生命周期 | **不受影响** | `host/mcp-client.js:12-15` 只 import `node:child_process`/`node:fs`/`node:path`/`node:url`，零 `@deepseek-ai/*` 依赖；`process.execPath` + `spawn` 是 Node API。`ctx.tools.register()` 仍返回 disposer（`dsh-tools/lib/index.js:484`），`ctx.effect` 仍在用（`dsh-tool-agent-team` 全篇） |
| client slot 注册 | **不受影响** | `conversation.input.left` 在 0.3.0-rc.2 仍存在，声明为 `kind:'list', scope:'session'`（`dsh-client-ui-conversation/lib/client.js` 的 slot 表）。`slots.register({name,id,order,label,inject}, Component)` 签名不变；`inject` 对 strict session slot 是**位置参数** `(sessionId, actions?)`（`dsh-client-ui-slots/src/client/index.ts:652-676, 905-906`），本插件 `client.js:211` 的 `inject: (sessionId) => ({ sessionId })` 正好对 |
| `window.__ModuleLoader__.load({id,factory})` | **不受影响** | `dsh-client-modules` 自己在用同一种注册方式（`dsh-client-modules/lib/client.js`），queue 模式仍然兼容 |
| `dsh.client.inject` 名单 | **不受影响** | `package.json:74-77` 列的是包名 `@deepseek-ai/dsh-client-ui-conversation`；`dsh-client-ui-conversation/package.json` 的 `dsh.client.inject` 也是同样的纯包名写法 |
| 注入声明是否齐全（会话状态那条线索） | **本插件不适用，且声明是齐的** | 它**不读** `useSessionStatus` / `uiSession.sessionStatus`：`client.js:195` 只有 `inject: ['slots']`，sessionId 来自 slot 的框架级 prop。`v0.2.2-rc.2/session-status-package/guide.md` 要求的是「组件调用 `useSessionStatus` 的包」才在 `dsh.client.inject` 里加——本插件不调用。Host 侧 service 读取全部有声明：`export const inject = ['tools']`（`host/index.js:141`）、`ctx.inject(['agents'])`（`:630`）、`ctx.inject(['webServer'])`（`:660`）、`ctx.inject(['commands'])`（`:701`）。`exec.agent` 是官方支持读法（`dsh-tools/lib/shared-DQyaYz78.js:1199-1200`：「a tool that needs an Agent checks `exec.agent`」） |
| React 19 | **不受影响** | `v0.2.3-alpha.2/react-19-client-runtime/guide.md` 列的被删 API（`ReactDOM.render`、`findDOMNode`、string refs、legacy context、函数组件上的 `defaultProps`/`propTypes`）本插件全都没用；`client.js` 只用 `createElement` + `useState`/`useEffect`/`useCallback`，且是纯 JS 无 TS 类型面 |
| `theme-standard-prop` / `responsive-standard-props` | **不受影响** | 两个指南都只约束「手搓完整 `GlobalStandardProps` 的 TypeScript 代码」或「自己注入 theme source 的插件」。本插件既不手搓 props（`theme-standard-prop/guide.md:14`）、也不注入 theme source，颜色走 `--dsw-alias-*` CSS 变量（`client.js:161-192`） |
| `factory-content-roots` / `hoc-slot-children-outlet` / `list-item-roots` | **不受影响** | 新增的 `[data-slot-item]` 包裹层是 `display: contents`（`list-item-roots/guide.md:17`），本身不产生盒子、不会裁剪；本插件 CSS 里没有 `>`、`+`、`::first-child`/`:last-child`/`:empty` 选择器，只有类名选择器。弹层 `.dsh-m3e-menu` 是 `position: absolute`（`client.js:185`），定位锚点 `position: relative` 的 `.dsh-m3e-chip-wrap` 由插件自己创建，仍在同一棵树内 |
| slot 契约里「fixed 弹层必须 portal」 | **不适用** | 该 slot 的自述是「**fixed** overlays must portal to the document body」（`dsh-cordis-client-runner` 的 slot 目录）。本插件用 `absolute` 而非 `fixed` |
| `session-panel-indicator-removed` / `slot-class-name-props` | **不适用** | 插件不碰 `conversation.session.panel.indicator`，也不用 `contextMenu.button` / `conversation.hero.brand.mark` |
| `bundle-row-package-selection` | **不受影响** | 该条只管「bundle 插入的 row 该加载哪份包」。本插件的 row 由它自己的 `cordis.patch.yml` 插入，bundle 未把 `dsh-m3e-mcp` 声明进 dependencies/peer/dev，因此仍按老规则加载 `<profile>/node_modules` 那份 0.5.4 |
| `node-24-22-3` | **不受影响** | Host 实际 `v24.22.3`（`m3e_status` 实测输出），满足 `^24.22.3`；本插件 `MIN_NODE_MAJOR = 22`（`host/index.js:46`）只是自己的下限守卫，`nodeSupported` 通过。`engines.node: ">=22"` 比宿主下限宽松，但不构成拒收 |
| `tool-call-parent` / `cordis-emit-error-isolation` | **不受影响** | 插件不读 `exec.parent`；`exec.signal` 仍是合法字段（`dsh-tool-agent-team/lib/index.js:346-347`）。`ctx.on` 的两个监听器都是同步不抛（`syncLiveSession` 内部 `.catch()`，`host/index.js:450`），不会撞上 `AggregateError` 那条 |

## 未确认

1. **会话状态键格式疑似变化，会连带把历史「开启」记录作废。**
   `sessions.json` 里现存的 key 是 `session-c7e0fc41-d85e-4b1e-acf3-40438567caf2`（带 `session-` 前缀），
   而运行时 `exec.agent.id` 现在是无前缀的 `9dee592f-b597-4d27-a796-b68341046114`（`m3e_status` 实测打印）。
   我在 `v0.2.2-rc.5`→`v0.3.0-rc.2` 的指南里**没有**找到 agent id 格式变更的条目，所以**不当作命中**，
   只记成风险：把门禁修好之后，历史 on 记录会全部落在错误 key 上 → 所有会话静默退回 off。
   建议修完后清一次 `sessions.json`，或在读取时兼容两种 key。
2. **MCP 管理面（`dsh-mcp-manager` / `dsh-mcp-client` / `dsh-mcp-account` / `dsh-mcp-resources`）
   是否 0.3.0 新增，无法证实。** 它们确实存在于 0.3.0-rc.2 的 asar（`node_modules/@deepseek-ai/` 下四个包都在），
   但本机只有 0.3.0-rc.2 一份 asar（`E:\test\dsh030\app\resources\app.asar` 与已安装那份同为 244547552 字节），
   没有 0.2.2-rc.5 的可对比产物；指南里也没有对应条目。
   因此**不算命中**——本插件绕过 `mcp-manager` 自持 stdio 客户端，属于「上游新增的可选能力」而非「被移除/改签名」。
   顺带：`host/mcp-client.js:3` 与根 `AGENTS.md` 里「the Harness does not ship `@deepseek-ai/dsh-mcp-client`」
   这句前提现在已过时（包就在 asar 里）；是否改成 `mcp-manager` 的 server-row 方式属于重构，不是本次适配范围。
3. **`/m3e/api/*` 五条路由省略 `auth` 的默认值是否与 0.2.2 一致未验证。**
   0.3.0-rc.2 的 `WebRoute.auth` 仍可选、缺省取 `'required'`（`dsh-host-webserver/src/index.ts:117-125`、
   `:780-782`：`auth ?? 'required'`）。插件自己另有 Bearer 令牌校验（`host/index.js:659-698` + `host/http-util.js`），
   `/m3e/api/token` 显式 `{ token: false }`。行为看起来自洽，但缺省策略是否变过我没有 0.2.2 的源码可比。

## 参考

- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\tool-registry-roots\guide.md` ← **唯一命中**
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\client-packages-dynamic-plugins\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\react-19-client-runtime\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\theme-standard-prop\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\responsive-standard-props\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\list-item-roots\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.2\bundle-row-package-selection\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.1\node-24-22-3\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.2-rc.2\session-status-package\guide.md`
- `E:\test\dsh030\docs-0.3.0\upgrade-guide\v0.2.3-alpha.3\office-tools-renamed-document\guide.md`（用于排除误判）

宿主源码引用路径（只读取证，不要改）：
`D:\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-tools\{lib\index.js,lib\pipeline.js,lib\shared-DQyaYz78.js}`、
`…\dsh-client-ui-slots\src\client\index.ts`、`…\dsh-host-webserver\src\index.ts`、`…\dsh-commands\src\index.ts`、
`…\dsh-tool-agent-team\lib\index.js`。

## 执行时更正的几点（2026-12-15 实测）

1. **版本与安装方式**：源码已升到 `0.5.5`（适配 0.3.0-rc.2）；profile 里原来的 `0.5.4` 是 npm registry 安装的旧包，不能直接原地打补丁。新代码用本地 `link:`/`file:` 安装到 profile，重启 DSH 后生效。
2. **`AgentToolRegistry` 的导入**：`@deepseek-ai/dsh-tools/pipeline` 在独立测试和 profile 插件目录里通常无法裸导入（宿主包在 asar 内）。代码先用 `await import('@deepseek-ai/dsh-tools/pipeline')` 尝试，失败时用契约等价的本地 `localAgentToolRegistry()` 兜底（与 `dsh-aoci` 同款）；两者都实现 `register(tool)`、`get(name, scope)`、`getAll(scope)`、`set(agent, names)`、`include()`。
3. **`engines.dsh` 已更新**：适配后代码实际依赖 0.3.0 的 `ctx.tools.include` / `AgentToolRegistry` API，因此从 `>=0.2.2-rc.1` 抬到 `>=0.3.0-rc.2`；原文"改了也没用"只适用于当时"被拒收"的语境。
4. **工具不能双重注册**：所有工具（2 个自有 + N 个 MCP）只能 `register` 进插件自己的 AgentToolRegistry，再 `ctx.tools.include(agentTools)` 一次；如果继续直接 `ctx.tools.register` 到根注册表，根注册表对每个 Agent 可见，按会话隔离会再次失效。
5. **`set(agent, names)` 的身份约束**：它按 Agent 对象身份（WeakMap）记账；同步时必须使用真实 Agent 对象（`agent/created`、`ctx.agents.list()`、`exec.agent`），不要创建 `{ id }` 临时对象。`set()` 的名字必须取自 `agentTools.getAll()` 当下已注册的名字。
6. **会话 key**：实测 `exec.agent.id` 是不带 `session-` 前缀的 UUID；`sessions.json` 里旧的 `session-*` 记录已清理，新会话默认 off。
7. **测试**：`tests/probe.mjs` 40 项全过（含 off 会话看不到任何插件工具、工具不直接注册到根 ctx.tools 两条新门禁）；`tests/reconnect.mjs` 已改用 `ctx.tools.include` 的 registry；非 win32 跳过 9 项，31 项通过。
