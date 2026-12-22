// tests/probe.mjs — 不重启 DSH 就验一遍：起假 ctx 跑 apply()，看桥是否真的把官方 MCP 拉起来、
// 注册 6 个 mcp__m3e__* 工具、能真调通一次、开关能卸能装、CLI 走的是插件自带那份，
// 以及三条"开关说开、其实没开"的回归：子进程死后不自欺、再点开启能重启、并发只起一个进程。
//
//   node tests/probe.mjs
//
// 四条功能判据（AGENTS.md 的验收线）：
//   1. 注册的工具 → 8 个（m3e_status / m3e_surface + 6 个 MCP 工具）
//   2. list_components → 一段组件清单
//   3. m3e_status   → running 6/6，server 版本
//   4. 关掉后/再打开 → 0 工具且进程停 / 6 个回来
// 路线判据：CLI 必须解析到 @m3e/mcp 这份 dependency，而不是回落到 npm 全局那份。
// 存活判据（win32 才有进程计数，其他平台跳过并标注）：
//   5. kill 掉子进程 → status 必须报 not running，工具面归零
//   6. 接着点"开启" → 真的重启出新进程，6 个工具回来
//   7. 并发两次"开启" → 只起一个子进程；一次"关闭"收干净，不留孤儿
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Keep probe-generated session records out of the user's real plugins-data.
const PROBE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-m3e-probe-'))
process.env.DSH_HOME = PROBE_HOME
process.on('exit', () => { try { fs.rmSync(PROBE_HOME, { recursive: true, force: true }) } catch { /* best effort */ } })
const { apply, compareVersions } = await import('../host/index.js')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const checks = []
const check = (name, pass, detail) => {
  checks.push({ name, pass: Boolean(pass) })
  console.log(`${pass ? '[ok]  ' : '[FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const waitFor = async (fn, timeoutMs = 15_000, stepMs = 150) => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) { if (await fn()) return true; await sleep(stepMs) }
  return false
}

// DSH 用 snapshotJsonValue 快照每个工具返回值：对象里带一个 own 的 undefined 属性就不是 lossless JSON，
// 会被判成 ToolOutputError("value is not lossless JSON")。这里做同款扫描，命中就返回路径。
const losslessIssue = (value, at = '$') => {
  if (value === null) return null
  const t = typeof value
  if (t === 'string' || t === 'boolean') return null
  if (t === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? null : `${at} is a non-lossless number`
  if (t !== 'object') return `${at} is ${t}`
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) return `${at}[${i}] is a hole`
      const issue = losslessIssue(value[i], `${at}[${i}]`)
      if (issue) return issue
    }
    return null
  }
  for (const [key, item] of Object.entries(value)) {
    const issue = losslessIssue(item, `${at}.${key}`)
    if (issue) return issue
  }
  return null
}

// 进程计数只在 Windows 上做；powershell 自己也是本进程的子进程，所以真实子进程数要减 1
const ps = (script) => {
  if (process.platform !== 'win32') return null
  try { return execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim() }
  catch { return null }
}
const childCount = () => {
  const out = ps(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Measure-Object).Count`)
  return out === null ? null : Math.max(0, Number(out) - 1)
}
const childPid = () => {
  const out = ps(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Select-Object -First 1).ProcessId`)
  return out ? Number(out) : null
}

// ---- 版本比较：纯函数，先测，不需要 server ----
check('版本比较：相等', compareVersions('2.13.8', '2.13.8') === 0, '2.13.8 == 2.13.8')
check('版本比较：大小与预发布序', compareVersions('2.14.0', '2.13.8') === 1 && compareVersions('2.13.8', '2.14.0') === -1 && compareVersions('3.0.0-rc.1', '3.0.0') === -1, '2.14 > 2.13.8；rc < 正式版')
check('版本比较：解析不了按相等（不造假告警）', compareVersions('not-a-version', '2.0.0') === 0, 'unparsable ==')

// 版本单一真源：package.json / dsh.plugin.json / mcp-client 上报的 clientInfo 必须同一值。
// 三处不一致时，"你跑的哪一版"无法回答；severInfo 上报的版本也会撒谎。
{
  const fs = await import('node:fs')
  const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))
  const pluginPath = fileURLToPath(new URL('../dsh.plugin.json', import.meta.url))
  const clientSrc = fs.readFileSync(fileURLToPath(new URL('../host/mcp-client.js', import.meta.url)), 'utf8')
  const pkgV = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version
  const pluginV = JSON.parse(fs.readFileSync(pluginPath, 'utf8')).version
  const readsPkg = /fs\.readFileSync\(pkgPath/.test(clientSrc) && /version\s*\|\|/.test(clientSrc)
  const hardcoded = /version:\s*'\d+\.\d+\.\d+'/.test(clientSrc)
  check('版本单一真源：package.json = dsh.plugin.json，且 client 从包清单读', pluginV === pkgV && readsPkg && !hardcoded, `pkg=${pkgV} plugin=${pluginV} readsPkg=${readsPkg} hardcoded=${hardcoded}`)
}

// 0.3.0 的 tools contract：register(tool) 单参；所有工具注册进插件自己的 AgentToolRegistry，
// 再通过 ctx.tools.include(registry) 挂入；set(agent, names) 对未注册名字抛错，getAll(agent)
// 才是该 Agent 的可见工具表。registered 只记录直接注册到根 ctx.tools 的调用（应为 0）。
const registered = new Map()
const commands = new Map()
const probeAgent = { id: 'probe-session-1' }
const otherAgent = { id: 'probe-session-2' }
const visibleFor = (registry, agent) => {
  if (!registry || typeof registry.getAll !== 'function') return []
  const list = registry.getAll(agent)
  return list.map((def) => (typeof def === 'string' ? def : def.name))
}
const defNamed = (registry, name, agent = undefined) => {
  if (!registry || typeof registry.getAll !== 'function') return undefined
  return registry.getAll(agent).find((def) => def && def.name === name)
}

const ctx = {
  tools: {
    register: (def) => { registered.set(def.name, def); return () => registered.delete(def.name) },
    include: (registry) => {
      ctx.included = registry
      return () => { if (ctx.included === registry) ctx.included = null }
    },
    // 0.3.0 的根注册表语义：根 register() 的工具对所有 Agent 可见；include() 的 registry 按 scope 过滤。
    getAll: (agent) => {
      const own = [...registered.values()]
      const fromIncluded = ctx.included ? ctx.included.getAll(agent) : []
      const names = new Set(own.map((def) => def.name))
      return [...own, ...fromIncluded.filter((def) => !names.has(def.name))]
    },
  },
  effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } },
  commands: { register: (def) => { commands.set(def.name, def); return () => commands.delete(def.name) } },
  inject: (_names, cb) => { try { cb(ctx) } catch { /* 没有 web 服务就跳过路由 */ } },
}

apply(ctx, { autoReconnect: false, studioAutostart: false })
const surf = defNamed(ctx.tools, 'm3e_surface')
if (!surf) {
  check('m3e_surface 已注册', false, '没拿到这个工具')
  process.exit(1)
}
const initiallyVisible = visibleFor(ctx.tools, probeAgent)
check('off 会话工具表里没有本插件工具（0.3.0 AgentToolRegistry 门禁）', initiallyVisible.length === 0, `probeVisible=${initiallyVisible.length}`)
check('工具只注册进 AgentToolRegistry，不直接注册到根 ctx.tools', registered.size === 0, `根注册表=${registered.size}`)
const firstOn = await surf.execute({ surface: 'on' }, { agent: probeAgent })
check('m3e_surface 返回值是 lossless JSON（无 undefined 字段）', losslessIssue(firstOn) === null, losslessIssue(firstOn) || 'ok')
const ready = await waitFor(() => visibleFor(ctx.tools, undefined).length === 8, 30_000)
const tools = visibleFor(ctx.tools, undefined)
const mcpTools = tools.filter((name) => name.startsWith('mcp__m3e__'))
console.log('注册的工具:', tools.join(', ') || '(无)')
const visible = visibleFor(ctx.tools, probeAgent)
const otherVisible = visibleFor(ctx.tools, otherAgent)
const sessionGate = visible.includes('m3e_status') && visible.includes('mcp__m3e__list_components')
  && !otherVisible.includes('m3e_status') && !otherVisible.includes('mcp__m3e__list_components')
check('注册 8 个工具（2 自有 + 6 MCP，且只在开启会话可见）', tools.length === 8 && mcpTools.length === 6 && sessionGate, `${tools.length} 个，其中 MCP ${mcpTools.length}${ready ? '' : '，等待超时'} sessionGate=${sessionGate} visible=${visible.length} other=${otherVisible.length}`)

const list = defNamed(ctx.tools, 'mcp__m3e__list_components')
if (list) {
  const out = await list.execute({}, { agent: probeAgent })
  const text = (out?.content || []).map((b) => b.text).join('\n')
  console.log('list_components 前 160 字:', text.slice(0, 160).replace(/\n/g, ' | '))
  check('list_components 有输出', text.length > 0, `${text.length} 字`)
} else {
  check('list_components 已注册', false, '没拿到这个工具')
}

let s = null
const status = defNamed(ctx.tools, 'm3e_status')
if (status) {
  s = await status.execute({}, { agent: probeAgent })
  check('m3e_status 返回值是 lossless JSON（无 undefined 字段）', losslessIssue(s) === null, losslessIssue(s) || 'ok')
  console.log('m3e_status:', JSON.stringify({
    cli: s.cli, source: s.cliSource, version: s.cliVersion,
    running: s.mcp.running, visible: s.mcp.visible, total: s.mcp.total, server: s.mcp.serverVersion,
  }))
  check('MCP 起来了：running 且 6/6', s.mcp.running && s.mcp.visible === 6 && s.mcp.total === 6, `${s.mcp.visible}/${s.mcp.total}`)
  check('CLI 走插件自带那份（@m3e/mcp dependency）', s.cliSource === 'package', `source=${s.cliSource || '(none)'} v${s.cliVersion || '?'}`)
  if (Array.isArray(s.cliAlternatives) && s.cliAlternatives.length > 0) {
    console.log('同时存在但未使用:', s.cliAlternatives.map((a) => `${a.source}@${a.version || '?'}${a.newer ? '(新)' : ''}`).join(', '))
  }
  check('版本门槛：解析到的 CLI 不低于 2.13.8', s.cliOutdated === false, `cliOutdated=${s.cliOutdated} min=${s.minCliVersion}`)
  check('Node 门槛：Host 的 node >= 22', s.nodeSupported === true, `node=${s.node}`)
} else {
  check('m3e_status 已注册', false, '没拿到这个工具')
}

if (surf) {
  const off = await surf.execute({ surface: 'off' }, { agent: probeAgent })
  const afterOff = visibleFor(ctx.tools, undefined)
  console.log('关掉后:', JSON.stringify({ surface: off.surface, visible: off.mcpTools?.visible, running: off.mcpTools?.running }), '| 工具数:', afterOff.length)
  check('关掉后：0 工具 + 进程停，本会话再不可见', off.mcpTools?.visible === 0 && off.mcpTools?.running === false && afterOff.length === 2
    && !visibleFor(ctx.tools, probeAgent).includes('m3e_status'), `visible=${off.mcpTools?.visible} running=${off.mcpTools?.running} 注册表=${afterOff.length}`)
  const on = await surf.execute({ surface: 'on' }, { agent: probeAgent })
  const afterOn = visibleFor(ctx.tools, undefined)
  console.log('再打开:', JSON.stringify({ surface: on.surface, visible: on.mcpTools?.visible, running: on.mcpTools?.running }), '| 工具数:', afterOn.length)
  check('再打开：6 个回来', on.mcpTools?.visible === 6 && on.mcpTools?.running === true && afterOn.length === 8, `visible=${on.mcpTools?.visible} running=${on.mcpTools?.running} 注册表=${afterOn.length}`)
  const rendered = surf.output.render({}, on)[0].text
  check('m3e_surface 渲染带上计数（不再只显示一截）', /6\/6 tools/.test(rendered), rendered)
} else {
  check('m3e_surface 已注册', false, '没拿到这个工具')
}

// ---- /m3e 命令：没有 chip 的场景（headless、键盘党） ----
const command = commands.get('m3e')
if (command) {
  const st = await command.handler({ rawInput: 'status', agent: probeAgent })
  check('/m3e status 报 running 与版本', st.kind === 'success' && /running/.test(st.text) && /\d+\.\d+\.\d+/.test(st.text), st.text.slice(0, 72))
  const sc = await command.handler({ rawInput: 'selfcheck', agent: probeAgent })
  check('/m3e selfcheck 真调了一次工具', sc.kind === 'success' && /ok/.test(sc.text), sc.text.slice(0, 76))
  const offText = await command.handler({ rawInput: 'off', agent: probeAgent })
  const onText = await command.handler({ rawInput: 'on', agent: probeAgent })
  check('/m3e off 与 on 都生效', /stopped/.test(offText.text) && /running/.test(onText.text), `${offText.text.slice(0, 26)} → ${onText.text.slice(0, 26)}`)
  const studio = await command.handler({ rawInput: 'studio', agent: probeAgent })
  check('/m3e studio 给得出地址或明确说不可达', /m3e studio:/.test(studio.text) && /http:\/\//.test(studio.text), studio.text.slice(0, 76))
  const bad = await command.handler({ rawInput: 'nope', agent: probeAgent })
  check('/m3e 非法参数给用法提示', bad.kind === 'error' && /Usage/.test(bad.text), bad.text.slice(0, 40))
} else {
  check('/m3e 命令已注册', false, '没拿到 m3e 命令')
}

// ---- 存活判据：进程死了不许自欺，点开启必须真重启，并发只许起一个 ----
if (surf && status && process.platform === 'win32') {
  const pid = childPid()
  if (pid) {
    execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' })
    await sleep(700)
    const dead = await status.execute({}, { agent: probeAgent })
    check('子进程被杀后 status 不再自欺', dead.mcp.running === false, `running=${dead.mcp.running} lastError=${String(dead.mcp.lastError || '').slice(0, 60)}`)
    check('子进程被杀后 MCP 工具消失、自有工具保留', visibleFor(ctx.tools, probeAgent).length === 2 && !visibleFor(ctx.tools, probeAgent).some((name) => name.startsWith('mcp__m3e__')), `该会话可见=${visibleFor(ctx.tools, probeAgent).join(',')}`)
    check('另一个未开启会话仍看不到任何本插件工具', visibleFor(ctx.tools, otherAgent).length === 0, `other=${visibleFor(ctx.tools, otherAgent).length}`)
    const revived = await surf.execute({ surface: 'on' }, { agent: probeAgent })
    await sleep(400)
    const kids = childCount()
    check('再点开启：真的重启', revived.mcpTools?.running === true && revived.mcpTools?.visible === 6 && (kids === null || kids === 1), `visible=${revived.mcpTools?.visible} 子进程=${kids}`)
  } else {
    check('取到子进程 pid（存活判据前置）', false, '没找到子进程') 
  }

  await surf.execute({ surface: 'off' }, { agent: probeAgent })
  const [x, y] = await Promise.all([
    surf.execute({ surface: 'on' }, { agent: probeAgent }),
    surf.execute({ surface: 'on' }, { agent: otherAgent }),
  ])
  await sleep(600)
  const raced = childCount()
  check('并发两个会话开启只起一个进程', raced === null || raced === 1, `子进程=${raced} a=${x.mcpTools?.running} b=${y.mcpTools?.running}`)
  await surf.execute({ surface: 'off' }, { agent: probeAgent })
  await surf.execute({ surface: 'off' }, { agent: otherAgent })
  await sleep(600)
  const leftover = childCount()
  check('关闭后不留孤儿进程', leftover === null || leftover === 0, `子进程=${leftover}`)
} else {
  console.log('[skip] 存活判据需要 win32 的进程计数；在 ' + process.platform + ' 上跳过')
}

// 收尾：把本探针会话的开关留在 on，并确认工具面完整
const final = surf ? await surf.execute({ surface: 'on' }, { agent: probeAgent }) : null
check('收尾：开关停在 on 且 6 工具在位', final !== null && final.mcpTools?.running === true && final.mcpTools?.visible === 6 && visibleFor(ctx.tools, undefined).length === 8, final ? `visible=${final.mcpTools?.visible} 注册表=${visibleFor(ctx.tools, undefined).length}` : '没有 surf')

// ---- 错误注入：tests/fixtures/fake-mcp.mjs 按模式装死，验三条超时 + 一次启动即崩 ----
// 这一组刻意用独立的假 ctx，不碰上面那个真实例；fixture 的进程数只数命令行含 fake-mcp 的。
const FIXTURE = fileURLToPath(new URL('./fixtures/fake-mcp.mjs', import.meta.url))
const makeInstance = () => {
  const map = new Map()
  const fake = {
    tools: {
      register: (def) => { map.set(def.name, def); return () => map.delete(def.name) },
      include: (registry) => { fake.included = registry; return () => { if (fake.included === registry) fake.included = null } },
      getAll: (agent) => {
        const own = [...map.values()]
        const fromIncluded = fake.included ? fake.included.getAll(agent) : []
        const names = new Set(own.map((def) => def.name))
        return [...own, ...fromIncluded.filter((def) => !names.has(def.name))]
      },
    },
    effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } },
    inject: (_names, cb) => { try { cb(fake) } catch { /* skip */ } },
  }
  return { map, fake }
}
const countFixture = () => {
  // needle 拆开拼：否则这条 powershell 自己的命令行也会命中 *fake-mcp*，数出来永远是 1
  const out = ps(`$n='fake'+'-mcp'; (Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | Where-Object { $_.CommandLine -like "*$n*" } | Measure-Object).Count`)
  return out === null ? null : Number(out)
}
const runFake = (mode) => {
  process.env.FAKE_MCP_MODE = mode
  const instance = makeInstance()
  const agent = { id: `probe-fake-${mode}` }
  apply(instance.fake, { cli: FIXTURE, initTimeoutMs: 700, listTimeoutMs: 700, callTimeoutMs: 700 })
  const surface = defNamed(instance.fake.tools, 'm3e_surface')
  if (surface) surface.execute({ surface: 'on' }, { agent }).catch(() => {})
  return { ...instance, agent }
}
const statusOfFake = (instance) => defNamed(instance.fake.tools, 'm3e_status')

const t1 = runFake('hang-init')
await sleep(1700)
const t1Status = await statusOfFake(t1).execute({}, { agent: t1.agent })
check('握手超时：不进 running，lastError 指向 initialize', t1Status.mcp.running === false && /initialize timed out/.test(String(t1Status.mcp.lastError)), `running=${t1Status.mcp.running} lastError=${String(t1Status.mcp.lastError).slice(0, 56)}`)
check('握手超时：子进程被收掉，不留半开', (countFixture() ?? 0) === 0, `fixture 子进程=${countFixture()}`)

const t2 = runFake('hang-list')
await sleep(1700)
const t2Status = await statusOfFake(t2).execute({}, { agent: t2.agent })
check('tools/list 超时：不进 running，lastError 指向 tools/list', t2Status.mcp.running === false && /tools\/list timed out/.test(String(t2Status.mcp.lastError)), `running=${t2Status.mcp.running} lastError=${String(t2Status.mcp.lastError).slice(0, 56)}`)
check('tools/list 超时：工具面回滚（该会话只剩 2 个自有工具）', visibleFor(t2.fake.tools, t2.agent).length === 2, `该会话可见=${visibleFor(t2.fake.tools, t2.agent).length}`)

const t3 = runFake('hang-call')
await sleep(1300)
const ping = defNamed(t3.fake.tools, 'mcp__m3e__ping')
let callError = null
if (ping) { try { await ping.execute({}, { agent: t3.agent }) } catch (error) { callError = String(error?.message || error) } }
check('tools/call 超时：报超时而不是挂死', ping !== undefined && /tools\/call timed out/.test(String(callError)), callError ? callError.slice(0, 56) : '没有注册到 ping 工具')
const t3Status = await statusOfFake(t3).execute({}, { agent: t3.agent })
check('tools/call 超时：server 仍算活着（不误杀）', t3Status.mcp.running === true && t3Status.mcp.visible === 1, `running=${t3Status.mcp.running} visible=${t3Status.mcp.visible}`)

const t4 = runFake('crash')
await sleep(1300)
const t4Status = await statusOfFake(t4).execute({}, { agent: t4.agent })
check('进程立刻退出：not running，lastError 带上退出码', t4Status.mcp.running === false && /exited \(code 3/.test(String(t4Status.mcp.lastError)), `lastError=${String(t4Status.mcp.lastError).slice(0, 56)}`)
delete process.env.FAKE_MCP_MODE

// ---- 自动重连：独立进程跑（子进程归属清晰），探针只读它的 JSON 结论 ----
if (process.platform === 'win32') {
  let reconnect = null
  try {
    const raw = execFileSync(process.execPath, [fileURLToPath(new URL('./reconnect.mjs', import.meta.url))], { encoding: 'utf8', timeout: 90_000 })
    reconnect = JSON.parse(raw.trim().split('\n').pop())
  } catch (error) {
    reconnect = { error: String(error?.message || error) }
  }
  check('被杀后自动重连（不用手动开关）', Boolean(reconnect && reconnect.firstRestart && reconnect.firstRestart.running) && (reconnect.firstRestart.restarts || 0) >= 1, JSON.stringify(reconnect && reconnect.firstRestart))
  check('连续崩溃 4 次后停手并说明原因', Boolean(reconnect && reconnect.gaveUp && reconnect.gaveUp.running === false) && /auto-reconnect stopped/.test(String(reconnect && reconnect.gaveUp ? reconnect.gaveUp.error : '')), String(reconnect && reconnect.gaveUp ? reconnect.gaveUp.error : reconnect && reconnect.error || '').slice(0, 64))
} else {
  console.log('[skip] 自动重连需要 win32 的进程操作')
}

// ---- Studio 自动启动：插件加载时把独立站拉起来，卸载时把它收掉 ----
// 用 tests/fixtures/studio（一个只回 200 的假站）而不是真的 m3e-studio：
// 真站有 37MB 的 @m3e/web，起一次要几秒，这里要验的是"拉起来/收掉"这个动作本身。
const STUDIO_FIXTURE = fileURLToPath(new URL('./fixtures/studio', import.meta.url))
const STUDIO_PORT = 4400 + Math.floor(Math.random() * 400)
const STUDIO_URL = `http://127.0.0.1:${STUDIO_PORT}/`
const reachable = async (url) => {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(1200) }); return r.ok }
  catch { return false }
}
const makeProbeCtx = () => {
  const cleanups = []
  let command = null
  const probeCtx = {
    tools: {
      register: () => () => {},
      include: (registry) => { probeCtx.included = registry; return () => { if (probeCtx.included === registry) probeCtx.included = null } },
      getAll: (agent) => (probeCtx.included ? probeCtx.included.getAll(agent) : []),
    },
    effect: (fn) => { const d = fn(); cleanups.push(() => { if (typeof d === 'function') d() }) },
    commands: { register: (def) => { if (def && def.name === 'm3e') command = def; return () => {} } },
    inject: (_names, cb) => { try { cb(probeCtx) } catch { /* 没有 web 服务就跳过 */ } },
  }
  return { ctx: probeCtx, disposeAll: () => { while (cleanups.length > 0) cleanups.pop()() }, command: () => command }
}

const s1 = makeProbeCtx()
apply(s1.ctx, { startOnBoot: false, studioAutostart: true, studioDir: STUDIO_FIXTURE, studioUrl: STUDIO_URL, studioStartTimeoutMs: 8000 })
const studioUp = await waitFor(() => reachable(STUDIO_URL), 12_000, 200)
check('Studio 自动启动：插件加载后本地站能应答', studioUp === true, `${STUDIO_URL} reachable=${studioUp}`)
s1.disposeAll()
await sleep(800)
const studioDown = await reachable(STUDIO_URL)
check('Studio 收起：插件卸载后进程被收掉', studioDown === false, `仍可达=${studioDown}`)

const s2 = makeProbeCtx()
apply(s2.ctx, { startOnBoot: false, studioAutostart: false, studioDir: STUDIO_FIXTURE, studioUrl: STUDIO_URL })
await sleep(1200)
const leak = await reachable(STUDIO_URL)
check('studioAutostart=false：不起进程（退回只探活）', leak === false, `reachable=${leak}`)
s2.disposeAll()

const s3 = makeProbeCtx()
apply(s3.ctx, { startOnBoot: false, studioAutostart: true, studioDir: path.join(STUDIO_FIXTURE, 'nope'), studioUrl: 'http://127.0.0.1:1/' })
await sleep(200)
const studioCmd = s3.command()
const missing = studioCmd ? await studioCmd.handler({ rawInput: 'studio' }) : { kind: 'error', text: '(没有注册到 /m3e)' }
check('studioDir 指错时 /m3e studio 说清楚原因', missing.kind === 'error' && /dev[\\/]serve\.mjs/.test(missing.text), missing.text.slice(0, 88))
s3.disposeAll()

const failed = checks.filter((c) => !c.pass)
console.log(`\n${failed.length === 0 ? '全部通过' : `${failed.length} 项失败`}（${checks.length - failed.length}/${checks.length}）`)
if (failed.length > 0) {
  console.log('排查：')
  console.log('  CLI 没走 package  → 在插件目录跑 npm install（link: 安装法不会替你装依赖）')
  console.log('  进程起不来        → node --version（@m3e/mcp 要求 >=22），再看 m3e_status 的 last error')
  console.log('  死后仍报 running  → clientAlive() 被改回 Boolean(runtime.client) 了')
}
process.exit(failed.length === 0 ? 0 : 1)
