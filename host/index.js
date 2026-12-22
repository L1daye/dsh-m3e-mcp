// dsh-m3e-mcp — 把官方 @m3e/mcp 桥进 DSH，并给一个两档开关。
//
// 为什么需要这一层：DSH 不读工作区的 .mcp.json，也不随包提供 MCP 客户端。
// 现有每个 mcp__* 工具都是某个插件自己 spawn 子进程换来的（见 dsh-aoci / dsh-unslop）。
// 所以这里做三件事：
//   1. 用 process.execPath 起 `@m3e/mcp` 的 stdio 进程（不需要 npx，不依赖 PATH）
//   2. 把它列出的工具按会话注册成 mcp__m3e__<tool>：只有当前会话开启时才对该会话可见
//   3. 两档开关（关闭 / 开启）：关闭时该会话一个工具都不注册；没有会话开启时连 MCP 子进程都不留
//
// 状态落在 <DSH_HOME>/plugins-data/m3e/sessions.json，每个 Session 一条记录，重启后保持。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createMcpClient } from './mcp-client.js'
import { compareVersions, isNewerVersion, cliCandidates as cliCandidatesPure, resolveCli as resolveCliPure } from './cli-resolve.js'
import { GLOBAL_SESSION, normalizeSessionState, readSessionSurface, writeSessionSurface, isSessionEnabled } from './session-state.js'
import { createHttpAuth, guarded, readJsonBody, sendJson } from './http-util.js'
// 0.3.0+ 宿主以 @deepseek-ai/dsh-tools/pipeline 提供 AgentToolRegistry；本地源码/旧宿主可能解析不到，
// 所以用一个契约等价的最小实现保底。真正的调用仍优先在运行时走宿主包。
let HostAgentToolRegistry = null
try {
  const pipeline = await import('@deepseek-ai/dsh-tools/pipeline')
  HostAgentToolRegistry = pipeline && typeof pipeline.AgentToolRegistry === 'function' ? pipeline.AgentToolRegistry : null
} catch { /* host package unavailable: fall through to local registry */ }

function localAgentToolRegistry() {
  const entries = new Map()
  const added = new WeakMap()
  return {
    register(tool) {
      if (!tool || typeof tool.name !== 'string' || !tool.name) throw new Error('tool definition needs a name')
      if (entries.has(tool.name)) throw new Error(`tool "${tool.name}" is already registered`)
      entries.set(tool.name, tool)
      return () => { if (entries.get(tool.name) === tool) entries.delete(tool.name) }
    },
    include() { return () => {} },
    get(name, scope) {
      if (scope !== undefined && added.get(scope)?.has(name) !== true) return undefined
      return entries.get(name)
    },
    getAll(scope) {
      const all = [...entries.values()]
      if (scope === undefined) return all
      const names = added.get(scope)
      return names === undefined ? [] : all.filter((tool) => names.has(tool.name))
    },
    set(agent, names) {
      const unknown = names.filter((name) => !entries.has(name))
      if (unknown.length > 0) throw new Error(`cannot add unregistered tool${unknown.length > 1 ? 's' : ''} ${unknown.map((name) => `"${name}"`).join(', ')} to an Agent`)
      added.set(agent, new Set(names))
    },
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_DIR = path.resolve(HERE, '..')
const NODE = process.execPath

const HOME = process.env.USERPROFILE || process.env.HOME || os.homedir()
const DSH_HOME = process.env.DSH_HOME && process.env.DSH_HOME.trim()
  ? path.resolve(process.env.DSH_HOME.trim())
  : path.join(HOME, '.dsh')
const INSTALL_ROOT = path.join(DSH_HOME, 'plugins-data', 'm3e')
const SESSIONS_FILE = path.join(INSTALL_ROOT, 'sessions.json')
const TOKEN_FILE = path.join(INSTALL_ROOT, 'http.token')

const SERVER_NAME = 'm3e'
const TOOL_PREFIX = 'mcp__m3e__'

// 只要两档：关掉（一个工具都不注册）和打开（server 列出的全部工具）。
export const SURFACES = { off: { enabled: false }, on: { enabled: true } }
const SURFACE_ORDER = ['off', 'on']
const CLI_SOURCES = { config: 'config.cli', package: '插件自带（dependency）', global: 'npm 全局', prefix: 'npm_config_prefix' }

// 这个桥是对着 @m3e/mcp 2.13.8 的协议面写的：低于它就明确拒绝，别让一个老版本静默顶上来。
const MIN_CLI_VERSION = '2.13.8'
// @m3e/mcp 的 engines 是 node>=22，而子进程用的是 Host 自己的 node（process.execPath）——
// 版本不够时给一句人话，而不是让它在 import 阶段炸出一句 ESM 语法错误。
const MIN_NODE_MAJOR = 22

// Studio 目录的三条来源，按优先级：
//   config    —— cordis.patch.yml 里写死的 studioDir（开发态常用），入口是它自己的 dev/serve.mjs
//   bundled   —— 发版前 scripts/vendor-studio.mjs 生成的 studio/，入口是本插件的 host/studio-serve.mjs
//   sibling   —— 插件目录旁边的 m3e-studio（开发态并排放着的那种）
// 三条都要看得见入口文件才算数：缺了入口就等于目录不对，不许糊过去。
function resolveStudioDir(configured) {
  const explicit = typeof configured === 'string' ? configured.trim() : ''
  if (explicit) {
    const dir = path.resolve(explicit)
    try { if (fs.statSync(path.join(dir, 'dev', 'serve.mjs')).isFile()) return { dir, source: 'config', entry: path.join(dir, 'dev', 'serve.mjs') } } catch { /* fall through */ }
    return { dir: null, source: 'config', entry: null, missing: dir }
  }
  const bundled = path.join(PACKAGE_DIR, 'studio')
  try {
    if (fs.statSync(path.join(bundled, 'index.html')).isFile()) {
      return { dir: bundled, source: 'bundled', entry: path.join(PACKAGE_DIR, 'host', 'studio-serve.mjs') }
    }
  } catch { /* none */ }
  const sibling = path.resolve(PACKAGE_DIR, '..', 'm3e-studio')
  try { if (fs.statSync(path.join(sibling, 'dev', 'serve.mjs')).isFile()) return { dir: sibling, source: 'sibling', entry: path.join(sibling, 'dev', 'serve.mjs') } } catch { /* none */ }
  return { dir: null, source: 'none', entry: null }
}

// parseVersion / compareVersions / isNewerVersion 来自 ./cli-resolve.js（可单测，原 export 保留）。
export { compareVersions, isNewerVersion } from './cli-resolve.js'

/* 官方 CLI 装在哪：四条路，按顺序取第一条真实存在的文件。
     1. config.cli        显式配置，永远第一（配了就不许被别的路悄悄顶掉，路径错就报错）
     2. package           @m3e/mcp 现在是本插件的普通 dependency；require.resolve 从包目录往上走，
                          覆盖 npm 的嵌套落点与 pnpm hoisted 提升到 profile 的那一种
     3. global            %APPDATA%\npm\node_modules —— 老用户的 npm i -g 仍然算数
     4. prefix            npm_config_prefix，换过 --prefix 的人落在这里

   为什么 2 必须排在 3 前面：插件装下来就带着自己那份，跑哪一版由它的 lockfile 决定，
   而不是被用户碰巧全局装了什么牵着走。全局那份不会消失——它只是降级成兜底，
   并且当两份同时存在时在 m3e_status 里点名（"also on disk"），免得版本漂移变成静默错误。

   注意 link: 安装法（profile 里写 link:E:/...）：pnpm 只建软链，不装被链对象的依赖，
   所以开发态要靠插件目录自己的 node_modules —— 在插件目录跑一次 npm install。 */
const CLI_PKG_DIR = path.join('node_modules', '@m3e', 'mcp')

function fileExists(file) {
  try { return fs.existsSync(file) } catch { return false }
}

function packageDirFromRequire() {
  try {
    const require = createRequire(path.join(PACKAGE_DIR, 'package.json'))
    return path.dirname(require.resolve('@m3e/mcp/package.json'))
  } catch { return null }
}

// require.resolve 的兜底：手动往上走，覆盖它因为 exports 限制或解析怪癖没命中的情况
function findUpPackageDir() {
  let dir = PACKAGE_DIR
  for (;;) {
    const candidate = path.join(dir, CLI_PKG_DIR)
    if (fileExists(path.join(candidate, 'package.json'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

// CLI 四路解析的语义在 ./cli-resolve.js（纯逻辑，依赖注入，可单测）。
// 这里只负责把它需要的外部世界喂进去：真实 fs、process.env、HOME、解析出来的 packageDir。
const CLI_IO = { readFile: (file) => fs.readFileSync(file, 'utf8'), exists: (file) => fileExists(file) }
function cliResolveInput(configured) {
  return { configured, packageDir: packageDirFromRequire() || findUpPackageDir(), home: HOME, env: process.env, io: CLI_IO }
}
const cliCandidates = (configured) => cliCandidatesPure(cliResolveInput(configured))
const resolveCli = (configured) => resolveCliPure(cliResolveInput(configured))

// ---- 会话开关状态 -----------------------------------------------------------------------
const readJsonFile = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
const sessionState = normalizeSessionState(readJsonFile(SESSIONS_FILE, {}))
function persistSessionState() {
  fs.mkdirSync(INSTALL_ROOT, { recursive: true })
  fs.writeFileSync(SESSIONS_FILE, `${JSON.stringify(sessionState, null, 2)}\n`)
}
function readSurface(sessionId = GLOBAL_SESSION) {
  return readSessionSurface(sessionState, sessionId)
}
function writeSurface(sessionId, name) {
  const next = name === 'on' ? 'on' : 'off'
  const record = writeSessionSurface(sessionState, sessionId, next)
  persistSessionState()
  return record
}

// ---- 工具 -------------------------------------------------------------------------------
export const inject = ['tools']

function statusTool(hooks) {
  return {
    name: 'm3e_status',
    description:
      'Report the m3e bridge for the current conversation: where the official @m3e/mcp CLI was found, whether its server process is running, how many tools it serves on the current surface, and this conversation\'s switch position. Read-only.',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'object' },
      render: (_a, v) => {
        const source = CLI_SOURCES[v.cliSource] || v.cliSource || ''
        const cliLine = v.cli
          ? `  cli: ${v.cli}${v.cliVersion ? ` (v${v.cliVersion})` : ''}${source ? ` — ${source}` : ''}${v.cliMissing ? '  ← 这个路径不存在' : ''}`
          : '  cli: NOT FOUND — 在插件目录 npm install（@m3e/mcp 是它的 dependency），或 npm i -g @m3e/mcp'
        const lines = [
          `m3e: ${v.mcp.running ? 'running' : 'not running'} — ${v.mcp.visible}/${v.mcp.total} tools on surface "${v.surface}" (session ${v.sessionId})${v.mcp.serverVersion ? ` (server ${v.mcp.serverVersion})` : ''}`,
          cliLine,
          `  node: ${v.node}`,
          `  package: ${v.packageDir}`,
          `  sessions: ${v.sessionsFile}`,
        ]
        if (v.cliAlternatives && v.cliAlternatives.length > 0) {
          lines.push(`  also on disk（未使用）: ${v.cliAlternatives.map((a) => `${a.source}${a.version ? `@${a.version}` : ''}${a.newer ? '（比在用的新）' : ''} ${a.file}`).join('; ')}`)
        }
        if (v.cliOutdated) lines.push(`  warning: @m3e/mcp ${v.cliVersion || '?'} 低于这个桥要求的 ${v.minCliVersion}，不会启动`)
        if (v.nodeSupported === false) lines.push(`  warning: @m3e/mcp 需要 Node >= 22，当前 Host 是 ${v.node}`)
        if (v.mcp.lastError) lines.push(`  last error: ${v.mcp.lastError}`)
        if (v.surface === 'off') lines.push('  note: surface 在本会话是关的，mcp__m3e__* 不会出现在本会话。要用请在输入框左侧的 m3e 开关里开启，或运行 /m3e on。')
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(_args, exec) { return hooks.statusReport(exec && exec.agent ? exec.agent.id : GLOBAL_SESSION) },
  }
}

function surfaceTool(hooks) {
  return {
    name: 'm3e_surface',
    description:
      'Read or switch the m3e tool surface for the current conversation only. "off" removes every mcp__m3e__* tool from this session (the server stops when no other session is on); "on" starts it and makes the tools visible in this session. Leave surface out to read the current position. Other sessions are unaffected. Switching is immediate — no restart.',
    parameters: {
      type: 'object',
      properties: {
        surface: { type: 'string', enum: SURFACE_ORDER, description: 'Tier to switch to. Leave out to read the current one.' },
      },
    },
    output: {
      schema: { type: 'object' },
      render: (_a, v) => {
        // execute 返回的是扁平字段，早先这里读 v.mcpTools，界面上就只剩 "m3e surface: on" 一截
        const t = v.mcpTools || v
        const tools = t && Number.isFinite(t.total) ? ` — ${t.visible}/${t.total} tools, ${t.running ? 'server running' : 'server stopped'}` : ''
        const err = v.error ? `\n${v.error}` : ''
        return [{ type: 'text', text: `m3e surface: ${v.surface}${tools}${err}` }]
      },
    },
    async execute(args, exec) {
      const sessionId = exec && exec.agent && exec.agent.id ? exec.agent.id : GLOBAL_SESSION
      const wanted = args && typeof args.surface === 'string' ? args.surface : null
      if (wanted && !Object.prototype.hasOwnProperty.call(SURFACES, wanted)) {
        throw new Error(`unknown surface "${wanted}"; use one of ${SURFACE_ORDER.join(', ')}`)
      }
      return hooks.setSurface(sessionId, wanted, exec && exec.agent ? exec.agent : null)
    },
  }
}

export function apply(ctx, config) {
  const raw = config || {}
  const resolved = resolveCli(raw.cli)
  const studioResolved = resolveStudioDir(raw.studioDir)
  const nodeMajor = Number(String(process.versions.node || '0').split('.')[0])
  const settings = {
    cli: resolved.file,
    cliSource: resolved.source,
    cliVersion: resolved.version,
    cliMissing: resolved.missing,
    cliAlternatives: resolved.alternatives,
    minCliVersion: MIN_CLI_VERSION,
    cliOutdated: Boolean(resolved.version && compareVersions(resolved.version, MIN_CLI_VERSION) < 0),
    nodeSupported: nodeMajor >= MIN_NODE_MAJOR,
    initTimeoutMs: Number.isFinite(raw.initTimeoutMs) ? Math.max(100, Math.trunc(raw.initTimeoutMs)) : 20_000,
    listTimeoutMs: Number.isFinite(raw.listTimeoutMs) ? Math.max(100, Math.trunc(raw.listTimeoutMs)) : 30_000,
    callTimeoutMs: Number.isFinite(raw.callTimeoutMs) ? Math.max(1000, Math.trunc(raw.callTimeoutMs)) : 120_000,
    // 子进程意外死掉后自动重启；60 秒窗口内最多补 3 次，越界就停手并在状态里说清楚。
    autoReconnect: raw.autoReconnect !== false,
    // Studio 是独立静态站，桥只负责跳转；默认端口与 m3e-studio 的 npm run studio 对齐。
    studioUrl: typeof raw.studioUrl === 'string' && raw.studioUrl.trim() ? raw.studioUrl.trim() : 'http://127.0.0.1:4317/',
    // 插件加载时顺手把 Studio 拉起来（默认开）：先探活、没起才 spawn 它的 dev/serve.mjs。
    // 关掉这个 knob 就退回老行为——只探活、只跳转，不启动任何东西。
    studioAutostart: raw.studioAutostart !== false,
    studioDir: studioResolved.dir,
    studioDirSource: studioResolved.source,
    studioDirMissing: studioResolved.missing || null,
    studioEntry: studioResolved.entry,
    studioStartTimeoutMs: Number.isFinite(raw.studioStartTimeoutMs) ? Math.max(500, Math.trunc(raw.studioStartTimeoutMs)) : 15_000,
    reconnectDelays: Array.isArray(raw.reconnectDelaysMs) && raw.reconnectDelaysMs.length > 0
      ? raw.reconnectDelaysMs.map((ms) => Math.max(0, Math.trunc(Number(ms) || 0)))
      : [1000, 4000, 9000],
  }

  const runtime = {
    client: null, tools: [], disposers: new Map(), total: 0, visible: 0, lastError: null, serverVersion: null,
    reconnectTimer: null, crashTimes: [], restarts: 0, reconnecting: false, disposed: false,
    liveSessions: new Set(), liveAgents: new Map(),
    studio: null, studioStarting: null, studioError: null,
  }
  const agentTools = HostAgentToolRegistry ? new HostAgentToolRegistry() : localAgentToolRegistry()
  let agentsService = null

  const disposeMcpTools = () => {
    for (const dispose of runtime.disposers.values()) { try { dispose?.() } catch { /* keep going */ } }
    runtime.disposers.clear()
  }

  // "有 client 对象"不等于"进程活着"：子进程退出后 client 仍在，所有健康判断都必须问 state.running。
  // 之前用 Boolean(runtime.client) 判活，结果是子进程死了还报 running:true，再点"开启"也不会重启。
  const clientAlive = () => Boolean(runtime.client && runtime.client.state.running)

  const stopClient = () => {
    const client = runtime.client
    runtime.client = null
    if (client) { try { client.stop() } catch { /* gone */ } }
    disposeMcpTools()
    runtime.tools = []
    runtime.total = 0
    runtime.visible = 0
    runtime.serverVersion = null
  }

  const mcpDefinition = (tool) => {
    const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && tool.inputSchema.type === 'object'
      ? tool.inputSchema
      : { type: 'object', properties: {} }
    const readOnly = tool.annotations && tool.annotations.readOnlyHint === true
    return {
      name: `${TOOL_PREFIX}${tool.name}`,
      description: `${tool.description || tool.name}${readOnly ? ' (read-only)' : ''}`,
      parameters: schema,
      timeoutMs: settings.callTimeoutMs,
      output: {
        schema: { type: 'object' },
        render: (_args, value) => {
          const blocks = []
          if (value && Array.isArray(value.content)) {
            for (const block of value.content) if (block && block.type === 'text' && typeof block.text === 'string') blocks.push({ type: 'text', text: block.text })
          }
          if (blocks.length === 0) blocks.push({ type: 'text', text: '(m3e returned no output)' })
          if (value && value.ok === false) blocks.unshift({ type: 'text', text: `m3e ${tool.name} failed:` })
          return blocks
        },
      },
      async execute(args, exec) {
        const sessionId = exec && exec.agent && exec.agent.id ? exec.agent.id : GLOBAL_SESSION
        if (!isSessionEnabled(sessionState, sessionId)) throw new Error('the m3e surface is off in this session; enable it with the composer m3e switch or /m3e on')
        const client = runtime.client
        if (!client) throw new Error('the m3e MCP server is not running: surface is off, or it failed to start. Call m3e_status for the last error.')
        return client.callTool(tool.name, args && typeof args === 'object' ? args : {}, { signal: exec?.signal, timeoutMs: settings.callTimeoutMs })
      },
    }
  }

  const registryCounts = () => ({ total: runtime.total, visible: runtime.disposers.size, running: clientAlive() })
  const sessionCounts = (sessionId) => ({
    total: runtime.total,
    visible: isSessionEnabled(sessionState, sessionId) ? runtime.disposers.size : 0,
    running: clientAlive(),
  })
  const anyLiveSessionEnabled = () => [...runtime.liveSessions].some((id) => isSessionEnabled(sessionState, id))
  // 0.3.0: AgentToolRegistry 的可见集合按 Agent 对象身份（WeakMap）记账，set(agent, names) 的
  // names 必须是当下已注册进 registry 的名字。所有工具（2 自有 + N 个 MCP）都只注册进 agentTools，
  // 再通过 ctx.tools.include(agentTools) 暴露；绝不能同时注册到根 ctx.tools，否则会泄漏给所有会话。
  const registeredToolNames = () => {
    try { return agentTools.getAll().map((tool) => tool.name) } catch { return [] }
  }
  const liveAgentList = () => {
    const byId = new Map()
    if (agentsService && typeof agentsService.list === 'function') {
      try {
        for (const agent of agentsService.list()) if (agent && typeof agent.id === 'string') byId.set(agent.id, agent)
      } catch { /* agents service gone */ }
    }
    for (const [id, agent] of runtime.liveAgents) if (agent && !byId.has(id)) byId.set(id, agent)
    return [...byId.values()]
  }
  const syncAgentTools = (agent) => {
    if (!agent || typeof agent.id !== 'string') return
    const names = isSessionEnabled(sessionState, agent.id) ? registeredToolNames() : []
    try { agentTools.set(agent, names) } catch (error) {
      console.error(`[dsh-m3e-mcp] cannot assign tools to session ${agent.id}: ${String(error?.message || error)}`)
    }
  }
  const syncRegisteredTools = () => {
    for (const agent of liveAgentList()) syncAgentTools(agent)
  }

  const statusReport = async (sessionId = GLOBAL_SESSION) => ({
    node: process.version,
    cli: settings.cli,
    cliSource: settings.cliSource,
    cliVersion: settings.cliVersion,
    cliMissing: settings.cliMissing,
    minCliVersion: settings.minCliVersion,
    cliOutdated: settings.cliOutdated,
    nodeSupported: settings.nodeSupported,
    cliAlternatives: settings.cliAlternatives.map((a) => ({ source: a.source, file: a.file, version: a.version, newer: isNewerVersion(a.version, settings.cliVersion) })),
    packageDir: PACKAGE_DIR,
    sessionsFile: SESSIONS_FILE,
    sessionId,
    surface: readSurface(sessionId).surface,
    mcp: {
      serverName: SERVER_NAME,
      toolPrefix: TOOL_PREFIX,
      running: clientAlive(),
      visible: sessionCounts(sessionId).visible,
      total: runtime.total,
      serverVersion: runtime.serverVersion,
      lastError: runtime.lastError,
      restarts: runtime.restarts,
      reconnecting: runtime.reconnecting,
      autoReconnect: settings.autoReconnect,
    },
    studio: {
      url: settings.studioUrl,
      dir: settings.studioDir,
      dirSource: settings.studioDirSource,
      autostart: settings.studioAutostart,
      managed: studioChildAlive(),
    },
  })

  const hooks = { statusReport }

  const registerVisible = () => {
    disposeMcpTools()
    let visible = 0
    for (const tool of runtime.tools) {
      try {
        runtime.disposers.set(tool.name, agentTools.register(mcpDefinition(tool)))
        visible += 1
      } catch (error) { console.error(`[dsh-m3e-mcp] cannot register ${TOOL_PREFIX}${tool.name}: ${String(error?.message || error)}`) }
    }
    runtime.visible = visible
    syncRegisteredTools()
    return { visible, total: runtime.total, running: clientAlive() }
  }

  const startClient = async () => {
    if (!settings.cli) {
      runtime.lastError = 'the official MCP CLI was not found — run npm install in the plugin directory (@m3e/mcp is a dependency of it), or npm i -g @m3e/mcp, or set cli in the plugin config'
      throw new Error(runtime.lastError)
    }
    if (settings.cliMissing) {
      runtime.lastError = `config.cli points at a file that does not exist: ${settings.cli}`
      throw new Error(runtime.lastError)
    }
    if (!settings.nodeSupported) {
      runtime.lastError = `@m3e/mcp requires Node >= ${MIN_NODE_MAJOR}, but this Host runs ${process.version} (${NODE}) — upgrade the Host runtime, or point the bridge at a newer node`
      throw new Error(runtime.lastError)
    }
    if (settings.cliOutdated) {
      runtime.lastError = `the resolved @m3e/mcp is ${settings.cliVersion}, older than the ${MIN_CLI_VERSION} this bridge targets — update it (npm i @m3e/mcp@latest in the plugin directory) or point cli at a newer copy`
      throw new Error(runtime.lastError)
    }
    const client = createMcpClient({
      cli: NODE,
      argv: [settings.cli],
      callTimeoutMs: settings.callTimeoutMs,
      initTimeoutMs: settings.initTimeoutMs,
      listTimeoutMs: settings.listTimeoutMs,
    })
    client.onListChanged(() => {
      client.listTools()
        .then((tools) => { runtime.tools = tools; runtime.total = tools.length; registerVisible() })
        .catch((e) => { runtime.lastError = String(e?.message || e) })
    })
    // 进程一死就把状态归零，然后有条件地重连：留着死 client 会让"开启"变成空操作，还会报假的 running。
    client.onDown((reason) => {
      runtime.lastError = reason
      if (runtime.client !== client) return
      stopClient()
      scheduleReconnect()
    })
    try {
      await client.start()
    } catch (error) {
      try { client.stop() } catch { /* never started */ }   // 握手失败的子进程不能留
      throw error
    }
    runtime.client = client
    runtime.serverVersion = client.state.serverVersion
    try {
      runtime.tools = await client.listTools()
    } catch (error) {
      // 握手成功但 tools/list 失败：别停在一个"活着、0 工具、永不重试"的半开状态
      stopClient()
      throw error
    }
    runtime.total = runtime.tools.length
    runtime.lastError = null
    registerVisible()
    console.error(`[dsh-m3e-mcp] MCP server up: ${settings.cli} (v${settings.cliVersion || '?'}, ${settings.cliSource || '?'}, ${runtime.total} tools)`)
  }

  // 开关是唯一入口：关掉时既摘工具也停进程，所以"关闭"真的 0 上下文开销。
  // 一次只允许一个切换在跑：并发两次 on 会各 spawn 一个子进程，先起的那个没人 stop，变成孤儿
  // （实测：并发后 2 个进程，一次 off 只收掉 1 个）。后到的调用者复用同一个 Promise。
  const applySurfaceOnce = async () => {
    if (!anyLiveSessionEnabled()) { cancelReconnect(); runtime.crashTimes = []; stopClient(); return { ...registryCounts(), current: 'off' } }
    if (!clientAlive()) {
      stopClient()   // 死掉或半死的 client 先清干净，否则只会对着空工具表再 registerVisible 一遍
      try { await startClient() } catch (error) { runtime.lastError = String(error?.message || error); return { ...registryCounts(), error: `启动失败：${runtime.lastError}` } }
      return { ...registryCounts(), current: 'on' }
    }
    registerVisible()
    return { ...registryCounts(), current: 'on' }
  }
  let switching = null
  const applySurface = () => {
    if (!switching) switching = applySurfaceOnce().finally(() => { switching = null })
    return switching
  }
  hooks.applySurface = applySurface
  hooks.setSurface = async (sessionId, wanted, agentHint = null) => {
    runtime.liveSessions.add(sessionId)
    if (agentHint && typeof agentHint === 'object' && agentHint.id === sessionId) runtime.liveAgents.set(sessionId, agentHint)
    if (wanted === 'on' || wanted === 'off') writeSurface(sessionId, wanted)
    const liveAgent = runtime.liveAgents.get(sessionId) || (agentHint && agentHint.id === sessionId ? agentHint : null)
    if (liveAgent) syncAgentTools(liveAgent)
    const applied = await applySurface()
    if (liveAgent) syncAgentTools(liveAgent)
    syncRegisteredTools()
    // Tool outputs must be lossless JSON: an own property holding `undefined` fails DSH's
    // snapshotJsonValue and turns a successful switch into ToolOutputError "value is not lossless JSON".
    const result = { ...readSurface(sessionId), mcpTools: sessionCounts(sessionId) }
    if (applied.error !== undefined) result.error = applied.error
    return result
  }

  const syncLiveSession = (agent) => {
    if (runtime.disposed) return
    const sessionId = agent && typeof agent.id === 'string' ? agent.id : undefined
    if (!sessionId) return
    runtime.liveSessions.add(sessionId)
    runtime.liveAgents.set(sessionId, agent)
    syncAgentTools(agent)
    if (readSurface(sessionId).enabled) {
      applySurface().catch((error) => { runtime.lastError = String(error?.message || error) })
    }
  }
  const releaseLiveSession = (agent) => {
    const sessionId = agent && typeof agent.id === 'string' ? agent.id : undefined
    if (!sessionId) return
    runtime.liveSessions.delete(sessionId)
    runtime.liveAgents.delete(sessionId)
    if (!anyLiveSessionEnabled()) {
      cancelReconnect()
      runtime.crashTimes = []
      stopClient()
    }
  }

  // ---- 自动重连：只在"开关仍然开着"的前提下补，60 秒窗口内最多 3 次（1s / 4s / 9s）----------
  const RECONNECT_DELAYS = settings.reconnectDelays
  const RECONNECT_WINDOW_MS = 60_000
  const cancelReconnect = () => {
    if (runtime.reconnectTimer) { clearTimeout(runtime.reconnectTimer); runtime.reconnectTimer = null }
    runtime.reconnecting = false
  }
  function scheduleReconnect() {
    if (!settings.autoReconnect || runtime.disposed) return
    if (!anyLiveSessionEnabled()) return
    const now = Date.now()
    runtime.crashTimes = runtime.crashTimes.filter((at) => now - at < RECONNECT_WINDOW_MS)
    runtime.crashTimes.push(now)
    if (runtime.crashTimes.length > RECONNECT_DELAYS.length) {
      runtime.lastError = `MCP server crashed ${runtime.crashTimes.length} times within ${RECONNECT_WINDOW_MS / 1000}s; auto-reconnect stopped. Fix the cause, then switch off and on.`
      console.error(`[dsh-m3e-mcp] ${runtime.lastError}`)
      return
    }
    const delay = RECONNECT_DELAYS[runtime.crashTimes.length - 1]
    runtime.reconnecting = true
    runtime.reconnectTimer = setTimeout(() => {
      runtime.reconnectTimer = null
      if (runtime.disposed || !anyLiveSessionEnabled()) { runtime.reconnecting = false; return }
      runtime.restarts += 1
      // 复用同一把串行锁：重连和用户手动切档不能各起一个进程
      applySurface().finally(() => { runtime.reconnecting = false })
    }, delay)
    if (runtime.reconnectTimer.unref) runtime.reconnectTimer.unref()
    console.error(`[dsh-m3e-mcp] MCP server died; retry ${runtime.crashTimes.length}/${RECONNECT_DELAYS.length} in ${delay}ms`)
  }

  // ---- 自检：把 probe 的判据搬进插件，用户不用截图问人 --------------------------------------
  const selfCheck = async (sessionId = GLOBAL_SESSION) => {
    const started = Date.now()
    const surface = readSurface(sessionId)
    if (!surface.enabled) return { ok: false, phase: 'surface', surface: surface.surface, error: 'surface is off in this session — run /m3e on first', ms: Date.now() - started }
    runtime.liveSessions.add(sessionId)
    await applySurface()
    if (!clientAlive()) return { ok: false, phase: 'start', surface: surface.surface, tools: 0, error: runtime.lastError, ms: Date.now() - started }
    const target = runtime.tools.find((tool) => tool.name === 'list_components') || runtime.tools[0]
    if (!target) return { ok: false, phase: 'list', surface: surface.surface, tools: runtime.total, error: 'server listed no tools', ms: Date.now() - started }
    try {
      const result = await runtime.client.callTool(target.name, {}, { timeoutMs: settings.callTimeoutMs })
      return { ok: result.ok !== false, phase: 'call', surface: surface.surface, tool: target.name, tools: runtime.total, ms: Date.now() - started }
    } catch (error) {
      return { ok: false, phase: 'call', surface: surface.surface, tool: target.name, tools: runtime.total, error: String(error?.message || error), ms: Date.now() - started }
    }
  }

  // ---- 更新检测：整个插件里唯一会主动联网的动作，只在用户显式点/敲时才做 --------------------
  const UPDATE_ENDPOINTS = [
    'https://registry.npmmirror.com/@m3e/mcp/latest',
    'https://registry.npmjs.org/@m3e%2Fmcp/latest',
  ]
  const checkUpdate = async () => {
    const current = settings.cliVersion
    for (const url of UPDATE_ENDPOINTS) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } })
        if (!response.ok) continue
        const body = await response.json()
        const latest = body && typeof body.version === 'string' ? body.version : null
        if (!latest) continue
        return { ok: true, current, latest, upToDate: compareVersions(current, latest) >= 0, source: new URL(url).host }
      } catch { /* try the next registry */ }
    }
    return { ok: false, current, latest: null, error: 'registry unreachable — this is the only action that uses the network' }
  }
  hooks.selfCheck = selfCheck
  hooks.checkUpdate = checkUpdate

  // ---- Studio：独立静态站 ---------------------------------------------------------------
  // 早期定位是"桥只探活、不启动"，代价是每次重启电脑 Studio 就没了，用户还得手动去
  // m3e-studio 目录跑 npm run studio。现在插件加载时顺手拉起它（studioAutostart，默认开）。
  // 关键顺序永远是"先探活、再启动"：上次没被收掉的进程会被沿用，不会起第二个抢端口。
  const studioPort = () => {
    try {
      const parsed = new URL(settings.studioUrl)
      return Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
    } catch { return 4317 }
  }
  const probeStudio = async () => {
    const url = settings.studioUrl
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'follow' })
      return { url, reachable: response.ok, status: response.status }
    } catch (error) {
      return { url, reachable: false, error: String(error?.name === 'TimeoutError' ? 'timeout' : (error?.message || error)) }
    }
  }
  const studioChildAlive = () => Boolean(runtime.studio && runtime.studio.exitCode === null && !runtime.studio.killed)
  const stopStudio = () => {
    const child = runtime.studio
    runtime.studio = null
    if (!child) return
    try { child.kill() } catch { /* already gone */ }
  }
  const studioStatus = async () => ({
    ...(await probeStudio()),
    dir: settings.studioDir,
    dirSource: settings.studioDirSource,
    dirMissing: settings.studioDirMissing,
    autostart: settings.studioAutostart,
    managed: studioChildAlive(),
    port: studioPort(),
  })
  // 起一次并等到它真的能应答。已经有人占着这个端口就直接沿用，不再 spawn。
  const startStudio = async () => {
    if (runtime.studioStarting) return runtime.studioStarting
    runtime.studioStarting = (async () => {
      const before = await probeStudio()
      if (before.reachable) return { ...before, adopted: !studioChildAlive() }
      if (!settings.studioAutostart) return { ...before, skipped: 'studioAutostart=false' }
      if (!settings.studioDir || !settings.studioEntry) {
        const hint = settings.studioDirMissing
          ? `studioDir 指向的目录里没有 dev/serve.mjs：${settings.studioDirMissing}`
          : '没找到 Studio：包内 studio/ 不存在，插件旁边也没有 m3e-studio。跑一次 npm run vendor 把静态站打进来'
        return { ...before, error: hint }
      }
      const child = spawn(NODE, [settings.studioEntry, settings.studioDir, String(studioPort())], {
        cwd: settings.studioDir, stdio: 'ignore', windowsHide: true,
      })
      runtime.studio = child
      runtime.studioError = null
      let exitCode = null
      child.on('exit', (code) => { exitCode = code; if (runtime.studio === child) runtime.studio = null })
      child.on('error', (error) => { runtime.studioError = String(error?.message || error) })
      const deadline = Date.now() + settings.studioStartTimeoutMs
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        if (exitCode !== null) {
          return { ...(await probeStudio()), error: `studio 进程退出（code ${exitCode}）${runtime.studioError ? `：${runtime.studioError}` : ''}` }
        }
        const status = await probeStudio()
        if (status.reachable) return { ...status, started: true }
      }
      return { ...(await probeStudio()), error: `studio ${settings.studioStartTimeoutMs}ms 内没有应答` }
    })()
    try { return await runtime.studioStarting } finally { runtime.studioStarting = null }
  }
  hooks.studioStatus = studioStatus
  hooks.startStudio = startStudio

  const definitions = [statusTool({ statusReport }), surfaceTool(hooks)]
  ctx.effect(() => {
    const disposers = []
    try {
      const includeResult = ctx.tools.include(agentTools)
      if (typeof includeResult === 'function') disposers.push(includeResult)
      for (const definition of definitions) disposers.push(agentTools.register(definition))
      syncRegisteredTools()
      return () => { while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } } }
    } catch (error) {
      while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } }
      throw error
    }
  }, 'dsh-m3e-mcp: host tools')

  ctx.effect(() => {
    const disposers = []
    if (typeof ctx.on === 'function') {
      const offCreated = ctx.on('agent/created', ({ agent }) => syncLiveSession(agent))
      const offDisposed = ctx.on('agent/disposed', ({ agent }) => releaseLiveSession(agent))
      if (typeof offCreated === 'function') disposers.push(offCreated)
      if (typeof offDisposed === 'function') disposers.push(offDisposed)
    }
    try {
      if (typeof ctx.inject === 'function') {
        ctx.inject(['agents'], (scope) => {
          try {
            agentsService = scope.agents || null
            if (scope.agents && typeof scope.agents.list === 'function') for (const agent of scope.agents.list()) syncLiveSession(agent)
          } catch { /* no agents service */ }
        })
      } else if (ctx.agents && typeof ctx.agents.list === 'function') {
        agentsService = ctx.agents
        for (const agent of ctx.agents.list()) syncLiveSession(agent)
      }
    } catch { /* no agents service */ }
    // Studio 跟着插件一起起：重启电脑之后不用再手动 npm run studio。
    if (settings.studioAutostart) {
      startStudio().then((result) => {
        if (!result.reachable) console.error(`[dsh-m3e-mcp] studio did not start: ${result.error || 'unknown'}`)
      }).catch((error) => {
        console.error(`[dsh-m3e-mcp] studio failed: ${String(error?.message || error)}`)
      })
    }
    return () => {
      while (disposers.length > 0) { try { disposers.pop()?.() } catch { /* ignore */ } }
      runtime.disposed = true
      runtime.liveAgents.clear()
      runtime.liveSessions.clear()
      cancelReconnect()
      stopClient()
      stopStudio()
    }
  }, 'dsh-m3e-mcp: sessions and studio')

  // ---- Web 路由（输入框那颗开关读它）-----------------------------------------------------
  const sessionIdOf = (req) => {
    try { return new URL(req.url || '/', 'http://localhost').searchParams.get('sessionId') || GLOBAL_SESSION } catch { return GLOBAL_SESSION }
  }
  const httpAuth = createHttpAuth(ctx, settings, TOKEN_FILE)
  ctx.inject(['webServer'], (webCtx) => {
    const route = (pathname, handler, options) => webCtx.effect(
      () => webCtx.webServer.register({ kind: 'exact', path: pathname, handler: options ? guarded(handler, httpAuth, options) : guarded(handler, httpAuth) }),
      `dsh-m3e-mcp: ${pathname} route`,
    )
    route('/m3e/api/token', (req, res) => sendJson(res, 200, { ok: true, token: httpAuth.token }), { token: false })
    route('/m3e/api/surface', async (req, res) => {
      let sessionId = sessionIdOf(req)
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          if (body && typeof body.sessionId === 'string' && body.sessionId) sessionId = body.sessionId
          if (body && typeof body.surface === 'string') writeSurface(sessionId, body.surface)
        } catch { /* keep current */ }
        const applied = await hooks.setSurface(sessionId, null)
        sendJson(res, 200, { ok: true, ...readSurface(sessionId), mcpTools: sessionCounts(sessionId), error: applied.error })
        return
      }
      sendJson(res, 200, { ok: true, ...readSurface(sessionId), mcpTools: sessionCounts(sessionId) })
    })
    route('/m3e/api/selfcheck', async (req, res) => {
      let sessionId = sessionIdOf(req)
      if (req.method === 'POST') {
        try { const body = await readJsonBody(req); if (body && typeof body.sessionId === 'string' && body.sessionId) sessionId = body.sessionId } catch { /* keep current */ }
      }
      const result = await selfCheck(sessionId)
      sendJson(res, 200, { ok: true, ...result })
    })
    route('/m3e/api/update', async (req, res) => {
      const result = await checkUpdate()
      sendJson(res, 200, { ok: true, ...result })
    })
    route('/m3e/api/studio', async (req, res) => {
      // ?start=1 是"点了才起"的那条路：机器刚重启、自动启动还没跑完，或者它当时失败了。
      const wantsStart = /[?&]start=1(?:&|$)/.test(req.url || '')
      const result = wantsStart ? await startStudio() : await studioStatus()
      sendJson(res, 200, { ok: true, ...result })
    })
  })

  // ---- /m3e 命令：没有那颗 chip 的场景（headless、键盘党）也能切 -----------------------------
  ctx.inject(['commands'], (commandCtx) => {
    commandCtx.effect(() => {
      const dispose = commandCtx.commands.register({
        definitionId: 'dsh-m3e-mcp',
        name: 'm3e',
        description: 'Switch the m3e catalog surface for this session (on/off), report status, self-check, or check for updates',
        handler: async (invocation) => {
          const sessionId = invocation && invocation.agent && invocation.agent.id ? invocation.agent.id : GLOBAL_SESSION
          const arg = String(invocation && invocation.rawInput ? invocation.rawInput : '').trim().toLowerCase()
          if (arg === 'on' || arg === 'off') {
            const result = await hooks.setSurface(sessionId, arg, invocation && invocation.agent ? invocation.agent : null)
            const t = result.mcpTools || result
            const text = result.error
              ? `m3e ${arg}: ${result.error}`
              : `m3e ${arg} — ${t.visible}/${t.total} tools in this session, ${t.running ? 'server running' : 'server stopped'}`
            return { kind: result.error ? 'error' : 'success', text }
          }
          if (arg === 'selfcheck') {
            const result = await selfCheck(sessionId)
            const detail = result.error || `${result.tools} tools, ${result.tool || 'no call'} answered`
            return { kind: result.ok ? 'success' : 'error', text: `m3e self-check (${result.phase}, ${result.ms}ms): ${result.ok ? 'ok' : 'failed'} — ${detail}` }
          }
          if (arg === 'update') {
            const result = await checkUpdate()
            if (!result.ok) return { kind: 'error', text: `m3e update check failed: ${result.error}` }
            const tail = result.upToDate ? 'up to date' : 'update available — npm i @m3e/mcp@latest'
            return { kind: 'success', text: `m3e ${result.current} · latest ${result.latest} (${result.source}) — ${tail}` }
          }
          if (arg === 'studio') {
            let studio = await studioStatus()
            if (!studio.reachable) studio = await startStudio()
            const tail = studio.reachable
              ? `${studio.url} (HTTP ${studio.status})${studio.managed ? ' · 由桥拉起' : ''}`
              : `${studio.url} 不可达：${studio.error || '未启动'}${studio.dir ? '' : ' · 没有 studio 目录，可在 cordis.patch.yml 里设 studioDir'}`
            return { kind: studio.reachable ? 'success' : 'error', text: `m3e studio: ${tail}` }
          }
          if (arg === 'status' || arg === '') {
            const status = await statusReport(sessionId)
            const mcp = status.mcp
            const tail = mcp.lastError ? ` · last error: ${mcp.lastError}` : ''
            return { kind: 'success', text: `m3e: ${mcp.running ? 'running' : 'stopped'} — ${mcp.visible}/${mcp.total} tools · surface ${status.surface} in this session · cli ${status.cliVersion || '?'} (${status.cliSource || 'none'})${tail}` }
          }
          return { kind: 'error', text: 'Usage: /m3e [status|on|off|selfcheck|update|studio]' }
        },
      })
      return () => { try { dispose?.() } catch { /* already gone */ } }
    }, 'dsh-m3e-mcp: /m3e command')
  })
}
